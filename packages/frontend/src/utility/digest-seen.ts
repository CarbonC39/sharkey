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

export function createDigestSeenStore(options: {
	userId: string;
	api?: DigestSeenApi;
	storage?: DigestSeenStorage;
	now?: () => number;
	debounceMs?: number;
	syncTimeoutMs?: number;
}) {
	const api = options.api ?? defaultApi;
	const storage = options.storage ?? defaultStorage;
	const now = options.now ?? (() => Date.now());
	const debounceMs = options.debounceMs ?? 3500;
	const storageKey = `miux:digestSeen:${options.userId}`;

	const buckets = new Map<string, Set<string>>();
	const dirtyKeys = new Set<string>();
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

	async function flush(): Promise<void> {
		if (flushTimer != null) {
			window.clearTimeout(flushTimer);
			flushTimer = null;
		}
		if (dirtyKeys.size === 0) return;
		if (flushPromise) {
			await flushPromise;
			if (dirtyKeys.size === 0) return;
		}

		const keysToSync = Array.from(dirtyKeys);
		for (const key of keysToSync) {
			dirtyKeys.delete(key);
		}

		flushPromise = (async () => {
			for (const key of keysToSync) {
				const set = buckets.get(key);
				if (!set || set.size === 0) continue;
				try {
					await api.set(DIGEST_REGISTRY_SCOPE, key, Array.from(set));
				} catch {
					// Re-mark dirty to retry later
					dirtyKeys.add(key);
				}
			}
		})().finally(() => {
			flushPromise = null;
		});

		await flushPromise;
	}

	async function syncFromRemote(): Promise<void> {
		let remote: Record<string, unknown> | undefined;
		let timer: number | undefined;
		try {
			const timeout = new Promise<undefined>(resolve => {
				timer = window.setTimeout(resolve, options.syncTimeoutMs ?? REMOTE_SYNC_TIMEOUT_MS);
			});
			const request = api.getAll(DIGEST_REGISTRY_SCOPE);
			void request.catch(() => {});
			remote = await Promise.race([request, timeout]);
		} catch {
			return;
		} finally {
			if (timer !== undefined) window.clearTimeout(timer);
		}
		if (remote === undefined) return;

		const currentMs = now();
		const expiredKeys: string[] = [];
		for (const [key, value] of Object.entries(remote)) {
			if (!key.startsWith(SEEN_KEY_PREFIX)) continue;
			if (isExpiredDayKey(key, currentMs)) {
				expiredKeys.push(key);
				buckets.delete(key);
				continue;
			}
			if (!Array.isArray(value)) continue;
			const ids = value.filter((v): v is string => typeof v === 'string');
			if (ids.length > 0) {
				mergeDayIds(key, ids);
			}
		}

		saveToLocal();

		for (const key of expiredKeys) {
			void api.remove(DIGEST_REGISTRY_SCOPE, key).catch(() => {});
		}
	}

	function applyRegistryUpdate(payload: RegistryUpdatePayload): boolean {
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

	async function clearAll(): Promise<void> {
		if (flushTimer != null) {
			window.clearTimeout(flushTimer);
			flushTimer = null;
		}
		dirtyKeys.clear();

		const keysToRemove = new Set<string>(buckets.keys());
		buckets.clear();
		storage.removeItem(storageKey);

		try {
			const remote = await api.getAll(DIGEST_REGISTRY_SCOPE);
			for (const key of Object.keys(remote)) {
				if (key.startsWith(SEEN_KEY_PREFIX)) {
					keysToRemove.add(key);
				}
			}
		} catch {
			// Ignore remote read failure
		}

		for (const key of keysToRemove) {
			try {
				await api.remove(DIGEST_REGISTRY_SCOPE, key);
			} catch {
				// Ignore individual removal error
			}
		}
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
