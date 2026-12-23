/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { miLocalStorage } from '@/local-storage.js';
import { misskeyApi } from '@/utility/misskey-api.js';

export const DIGEST_REGISTRY_SCOPE = ['client', 'digest'];
export const SEEN_KEY_PREFIX = 'seen:';
export const SEEN_RETENTION_DAYS = 14;
export const MAX_IDS_PER_DAY = 2000;
const REMOTE_SYNC_TIMEOUT_MS = 5000;

export type DigestSeenApi = {
	getAll: (scope: string[]) => Promise<Record<string, unknown>>;
	set: (scope: string[], key: string, value: string[]) => Promise<void>;
	remove: (scope: string[], key: string) => Promise<void>;
};

export type DigestSeenStorage = {
	getItem: (key: string) => string | null;
	setItem: (key: string, value: string) => void;
	removeItem: (key: string) => void;
};

export type RegistryUpdatePayload = {
	scope: string[];
	key: string;
	value: unknown;
};

export function formatUtcDayKey(ms: number): string {
	const d = new Date(ms);
	const year = d.getUTCFullYear();
	const month = String(d.getUTCMonth() + 1).padStart(2, '0');
	const day = String(d.getUTCDate()).padStart(2, '0');
	return `${SEEN_KEY_PREFIX}${year}-${month}-${day}`;
}

export function isExpiredDayKey(key: string, nowMs: number, retentionDays = SEEN_RETENTION_DAYS): boolean {
	if (!key.startsWith(SEEN_KEY_PREFIX)) return false;
	const datePart = key.slice(SEEN_KEY_PREFIX.length);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return true;
	const parsed = Date.parse(`${datePart}T00:00:00Z`);
	if (!Number.isFinite(parsed)) return true;
	const cutoff = nowMs - retentionDays * 86_400_000;
	return parsed < cutoff;
}

const defaultApi: DigestSeenApi = {
	getAll: (scope) => misskeyApi('i/registry/get-all', { scope }) as Promise<Record<string, unknown>>,
	set: async (scope, key, value) => {
		await misskeyApi('i/registry/set', { scope, key, value });
	},
	remove: async (scope, key) => {
		await misskeyApi('i/registry/remove', { scope, key });
	},
};

const defaultStorage: DigestSeenStorage = {
	getItem: (key) => miLocalStorage.getItem(key as `miux:${string}`),
	setItem: (key, value) => miLocalStorage.setItem(key as `miux:${string}`, value),
	removeItem: (key) => miLocalStorage.removeItem(key as `miux:${string}`),
};

async function withTimeout<T>(request: Promise<T>, timeoutMs: number): Promise<T> {
	let timer: number | undefined;
	void request.catch(() => {});
	try {
		const timeout = new Promise<never>((_, reject) => {
			timer = window.setTimeout(() => reject(new Error('Registry request timed out')), timeoutMs);
		});
		return await Promise.race([request, timeout]);
	} finally {
		if (timer !== undefined) window.clearTimeout(timer);
	}
}

function wait(ms: number): Promise<void> {
	return new Promise(resolve => window.setTimeout(resolve, ms));
}

export function createDigestSeenStore(options: {
	userId: string;
	api?: DigestSeenApi;
	storage?: DigestSeenStorage;
	now?: () => number;
	debounceMs?: number;
	syncTimeoutMs?: number;
	removeDelayMs?: number;
	removeRetryDelayMs?: number;
}) {
	const api = options.api ?? defaultApi;
	const storage = options.storage ?? defaultStorage;
	const now = options.now ?? (() => Date.now());
	const debounceMs = options.debounceMs ?? 3500;
	const syncTimeoutMs = options.syncTimeoutMs ?? REMOTE_SYNC_TIMEOUT_MS;
	const removeDelayMs = options.removeDelayMs ?? 550;
	const removeRetryDelayMs = options.removeRetryDelayMs ?? 1200;
	const storageKey = `miux:digestSeen:${options.userId}`;

	const buckets = new Map<string, Set<string>>();
	const dirtyKeys = new Set<string>();
	let hasSyncedRemote = false;
	let syncPromise: Promise<Set<string>> | null = null;
	let clearPromise: Promise<{ ok: boolean; failedKeys: string[] }> | null = null;
	let clearGeneration = 0;
	let removalQueue = Promise.resolve<string[]>([]);
	let nextRemovalAt = 0;
	let flushTimer: number | null = null;
	let flushPromise: Promise<void> | null = null;

	function loadFromLocal() {
		try {
			const raw = storage.getItem(storageKey);
			if (!raw) return;
			const parsed = JSON.parse(raw) as Record<string, unknown>;
			const currentMs = now();
			for (const [key, value] of Object.entries(parsed)) {
				if (!key.startsWith(SEEN_KEY_PREFIX) || isExpiredDayKey(key, currentMs)) continue;
				if (!Array.isArray(value)) continue;
				const ids = value.filter((v): v is string => typeof v === 'string');
				if (ids.length > 0) {
					buckets.set(key, new Set(ids.slice(-MAX_IDS_PER_DAY)));
				}
			}
		} catch {
			// Ignore malformed local cache
		}
	}

	function saveToLocal() {
		try {
			const serialized: Record<string, string[]> = {};
			for (const [key, set] of buckets.entries()) {
				if (set.size > 0) {
					serialized[key] = Array.from(set);
				}
			}
			storage.setItem(storageKey, JSON.stringify(serialized));
		} catch {
			// Ignore storage quota errors
		}
	}

	function hasSeen(noteId: string): boolean {
		for (const set of buckets.values()) {
			if (set.has(noteId)) return true;
		}
		return false;
	}

	function getSnapshot(): Set<string> {
		const result = new Set<string>();
		for (const set of buckets.values()) {
			for (const id of set) {
				result.add(id);
			}
		}
		return result;
	}

	function mergeDayIds(key: string, ids: readonly string[]): boolean {
		let set = buckets.get(key);
		if (!set) {
			set = new Set<string>();
			buckets.set(key, set);
		}
		let changed = false;
		for (const id of ids) {
			if (!set.has(id)) {
				set.add(id);
				changed = true;
			}
		}
		if (set.size > MAX_IDS_PER_DAY) {
			const trimmed = Array.from(set).slice(-MAX_IDS_PER_DAY);
			buckets.set(key, new Set(trimmed));
		}
		return changed;
	}

	function scheduleFlush() {
		if (flushTimer != null) return;
		flushTimer = window.setTimeout(() => {
			flushTimer = null;
			void flush();
		}, debounceMs);
	}

	function markSeen(noteIds: readonly string[]) {
		const toAdd = noteIds.filter(id => id && !hasSeen(id));
		if (toAdd.length === 0) return;

		const key = formatUtcDayKey(now());
		if (mergeDayIds(key, toAdd)) {
			dirtyKeys.add(key);
			saveToLocal();
			scheduleFlush();
		}
	}

	async function flushPending(): Promise<void> {
		if (flushTimer != null) {
			window.clearTimeout(flushTimer);
			flushTimer = null;
		}
		while (flushPromise) await flushPromise;
		if (dirtyKeys.size === 0 || clearPromise) return;

		const generation = clearGeneration;
		flushPromise = (async () => {
			if (!hasSyncedRemote) await syncFromRemote();
			if (!hasSyncedRemote) return;

			for (const key of Array.from(dirtyKeys)) {
				if (generation !== clearGeneration) return;
				dirtyKeys.delete(key);
				const set = buckets.get(key);
				if (!set || set.size === 0) continue;
				try {
					await withTimeout(api.set(DIGEST_REGISTRY_SCOPE, key, Array.from(set)), syncTimeoutMs);
				} catch {
					if (generation === clearGeneration) dirtyKeys.add(key);
				}
			}
		})().finally(() => {
			flushPromise = null;
		});

		await flushPromise;
	}

	async function flush({ timeoutMs }: { timeoutMs?: number } = {}): Promise<void> {
		const pending = flushPending();
		if (timeoutMs === undefined) {
			await pending;
		} else {
			await withTimeout(pending, timeoutMs).catch(() => {});
		}
	}

	async function readRemote(): Promise<Record<string, unknown>> {
		try {
			return await withTimeout(api.getAll(DIGEST_REGISTRY_SCOPE), syncTimeoutMs);
		} catch (err) {
			if ((err as { code?: string } | null)?.code === 'NO_SUCH_KEY') return {};
			throw err;
		}
	}

	async function removeRemoteKey(key: string, retry = true): Promise<boolean> {
		const delay = nextRemovalAt - Date.now();
		if (delay > 0) await wait(delay);
		nextRemovalAt = Date.now() + removeDelayMs;
		try {
			await withTimeout(api.remove(DIGEST_REGISTRY_SCOPE, key), syncTimeoutMs);
			return true;
		} catch (err) {
			const error = err as { code?: string; id?: string; status?: number; statusCode?: number; httpStatusCode?: number } | null;
			if (error?.code === 'NO_SUCH_KEY') return true;
			const rateLimited = error?.code === 'RATE_LIMIT_EXCEEDED' ||
				error?.id === 'd5826d14-3982-4d2e-8011-b9e9f02499ef' || error?.id?.startsWith('4090502b-') ||
				error?.status === 429 || error?.statusCode === 429 || error?.httpStatusCode === 429;
			if (!retry || !rateLimited) return false;
			if (removeRetryDelayMs > 0) await wait(removeRetryDelayMs);
			return removeRemoteKey(key, false);
		}
	}

	function removeRemoteKeys(keys: Iterable<string>): Promise<string[]> {
		removalQueue = removalQueue.then(async () => {
			const failedKeys: string[] = [];
			for (const key of keys) {
				if (!(await removeRemoteKey(key))) failedKeys.push(key);
			}
			return failedKeys;
		});
		return removalQueue;
	}

	async function mergeRemote(): Promise<Set<string>> {
		const learnedIds = new Set<string>();
		const remote = await readRemote().catch(() => undefined);
		if (!remote || clearPromise) return learnedIds;
		hasSyncedRemote = true;

		const previousIds = getSnapshot();
		const currentMs = now();
		const expiredKeys: string[] = [];
		for (const [key, value] of Object.entries(remote)) {
			if (!key.startsWith(SEEN_KEY_PREFIX)) continue;
			if (isExpiredDayKey(key, currentMs)) {
				expiredKeys.push(key);
				buckets.delete(key);
				dirtyKeys.delete(key);
				continue;
			}
			if (!Array.isArray(value)) continue;
			const ids = value.filter((v): v is string => typeof v === 'string');
			if (ids.length === 0) continue;

			// When trimming a merged bucket, keep pending local additions at the end.
			const local = buckets.get(key);
			const merged = new Set([...ids.filter(id => !local?.has(id)), ...(local ?? [])]);
			const retained = Array.from(merged).slice(-MAX_IDS_PER_DAY);
			buckets.set(key, new Set(retained));
			for (const id of retained) {
				if (!previousIds.has(id)) learnedIds.add(id);
			}
		}

		saveToLocal();
		if (expiredKeys.length > 0) void removeRemoteKeys(expiredKeys);
		return learnedIds;
	}

	function syncFromRemote(): Promise<Set<string>> {
		if (clearPromise) return Promise.resolve(new Set());
		syncPromise ??= mergeRemote().finally(() => {
			syncPromise = null;
		});
		return syncPromise;
	}

	function applyRegistryUpdate(payload: RegistryUpdatePayload): boolean {
		if (clearPromise) return false;
		if (
			payload.scope.length !== DIGEST_REGISTRY_SCOPE.length ||
			payload.scope.some((segment, i) => segment !== DIGEST_REGISTRY_SCOPE[i])
		) {
			return false;
		}
		if (!payload.key.startsWith(SEEN_KEY_PREFIX) || isExpiredDayKey(payload.key, now())) {
			return false;
		}
		if (!Array.isArray(payload.value)) return false;
		const ids = payload.value.filter((v): v is string => typeof v === 'string');
		const changed = mergeDayIds(payload.key, ids);
		if (changed) {
			saveToLocal();
		}
		return changed;
	}

	function clearAll(): Promise<{ ok: boolean; failedKeys: string[] }> {
		if (clearPromise) return clearPromise;
		dispose();
		clearGeneration++;
		dirtyKeys.clear();
		hasSyncedRemote = false;

		const keysToRemove = new Set(buckets.keys());
		buckets.clear();
		storage.removeItem(storageKey);

		clearPromise = (async () => {
			await Promise.all([flushPromise, syncPromise]);
			const remote = await readRemote().catch(() => undefined);
			for (const key of Object.keys(remote ?? {})) {
				if (key.startsWith(SEEN_KEY_PREFIX)) keysToRemove.add(key);
			}

			const failedKeys = await removeRemoteKeys(keysToRemove);
			return { ok: remote !== undefined && failedKeys.length === 0, failedKeys };
		})().finally(() => {
			clearPromise = null;
			if (dirtyKeys.size > 0) scheduleFlush();
		});
		return clearPromise;
	}

	function dispose() {
		if (flushTimer != null) {
			window.clearTimeout(flushTimer);
			flushTimer = null;
		}
	}

	loadFromLocal();

	return {
		markSeen,
		hasSeen,
		getSnapshot,
		flush,
		syncFromRemote,
		applyRegistryUpdate,
		clearAll,
		dispose,
	};
}

export type DigestSeenStore = ReturnType<typeof createDigestSeenStore>;

const sharedStores = new Map<string, DigestSeenStore>();

export function getSharedDigestSeenStore(userId: string): DigestSeenStore {
	let store = sharedStores.get(userId);
	if (!store) {
		store = createDigestSeenStore({ userId });
		sharedStores.set(userId, store);
	}
	return store;
}
