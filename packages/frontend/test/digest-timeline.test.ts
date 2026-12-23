/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test, vi } from 'vitest';
import * as Misskey from 'misskey-js';
import {
	buildDigestWindow,
	createDigestRawTimeline,
	hasCompletedDigestWindow,
	isOriginalDigestNote,
	mergeFetchedRawNotes,
	updateDigestWindows,
} from '@/utility/digest-timeline.js';
import {
	createDigestSeenStore,
	DIGEST_REGISTRY_SCOPE,
	formatUtcDayKey,
	isExpiredDayKey,
} from '@/utility/digest-seen.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const HOUR = 3600_000;

function makeNote(
	id: string,
	userId: string,
	hoursAgo: number,
	options: Record<string, unknown> = {},
): Misskey.entities.Note {
	return {
		id,
		userId,
		user: { id: userId, username: userId, name: userId },
		createdAt: new Date(NOW - hoursAgo * HOUR).toISOString(),
		text: `note ${id}`,
		cw: null,
		renoteId: null,
		renote: null,
		replyId: null,
		reply: null,
		fileIds: [],
		files: [],
		poll: null,
		reactions: {},
		renoteCount: 0,
		repliesCount: 0,
		...options,
	} as unknown as Misskey.entities.Note;
}

describe('digest-timeline', () => {
	test('appends unique notes and stops on an empty page or unchanged cursor', () => {
		const first = makeNote('first', 'alice', 1);
		const second = makeNote('second', 'bob', 2);
		const timeline = createDigestRawTimeline();
		const { notes, notesById } = timeline;

		mergeFetchedRawNotes(timeline, [first]);
		expect(timeline.rawExhausted).toBe(false);
		expect(timeline.cursorUntilId).toBe(first.id);

		mergeFetchedRawNotes(timeline, [{ ...first, text: 'duplicate' }, second, second]);
		expect(timeline.notes).toBe(notes);
		expect(timeline.notesById).toBe(notesById);
		expect(notes).toEqual([first, second]);
		expect(timeline.rawExhausted).toBe(false);
		expect(timeline.cursorUntilId).toBe(second.id);

		mergeFetchedRawNotes(timeline, [second]);
		expect(timeline.rawExhausted).toBe(true);
		expect(notes).toEqual([first, second]);

		const empty = createDigestRawTimeline();
		mergeFetchedRawNotes(empty, []);
		expect(empty.rawExhausted).toBe(true);
	});

	test('resumes and replaces an unfinished window before advancing', () => {
		const sinceMs = NOW - 24 * HOUR;
		const first = makeNote('first', 'alice', 1);
		const second = makeNote('second', 'bob', 12);
		const boundary = makeNote('boundary', 'carol', 24);
		const remaining = makeNote('remaining', 'dave', 24);
		const older = makeNote('older', 'eve', 25);

		const timeline = createDigestRawTimeline();
		mergeFetchedRawNotes(timeline, [first]);
		mergeFetchedRawNotes(timeline, [second]);
		mergeFetchedRawNotes(timeline, [boundary]);
		expect(hasCompletedDigestWindow(timeline, sinceMs)).toBe(false);
		const partial = updateDigestWindows([], buildDigestWindow(timeline.notes, {
			nowMs: NOW,
			sinceMs,
			untilMs: NOW,
			windowIndex: 0,
		}), hasCompletedDigestWindow(timeline, sinceMs));
		expect(partial.nextWindowIndex).toBe(0);
		expect(partial.windows[0].entries.map(entry => entry.id)).toEqual(['first', 'second', 'boundary']);

		mergeFetchedRawNotes(timeline, [boundary, remaining, older]);
		expect(timeline.notes).toEqual([first, second, boundary, remaining, older]);
		expect(hasCompletedDigestWindow(timeline, sinceMs)).toBe(true);
		const completed = updateDigestWindows(partial.windows, buildDigestWindow(timeline.notes, {
			nowMs: NOW,
			sinceMs,
			untilMs: NOW,
			windowIndex: partial.nextWindowIndex,
		}), hasCompletedDigestWindow(timeline, sinceMs));
		expect(completed.nextWindowIndex).toBe(1);
		expect(completed.windows).toHaveLength(1);
		expect(new Set(completed.windows[0].entries.map(entry => entry.id))).toEqual(new Set(['first', 'second', 'boundary', 'remaining']));
	});

	test('filters out pure renotes, replies to others, and own posts while keeping quotes and self-replies', () => {
		const original = makeNote('n1', 'alice', 1);
		const quote = makeNote('n2', 'alice', 2, {
			renoteId: 'target',
			renote: makeNote('target', 'bob', 5),
			text: 'my thoughts',
		});
		const pureRenote = makeNote('n3', 'alice', 1, {
			renoteId: 'target',
			renote: makeNote('target', 'bob', 5),
			text: null,
		});
		const replyToOther = makeNote('n4', 'alice', 1, {
			replyId: 'other-1',
			reply: makeNote('other-1', 'bob', 2),
		});
		const selfReply = makeNote('n5', 'alice', 1, {
			replyId: 'n1',
			reply: original,
		});
		const mine = makeNote('n6', 'me', 1);

		expect(isOriginalDigestNote(original, 'me')).toBe(true);
		expect(isOriginalDigestNote(quote, 'me')).toBe(true);
		expect(isOriginalDigestNote(selfReply, 'me')).toBe(true);
		expect(isOriginalDigestNote(pureRenote, 'me')).toBe(false);
		expect(isOriginalDigestNote(replyToOther, 'me')).toBe(false);
		expect(isOriginalDigestNote(mine, 'me')).toBe(false);
	});

	test('picks latest note for fresh authors and highest-engagement note for older authors, one entry per author', () => {
		const aliceFreshLatest = makeNote('a-latest', 'alice', 1, { reactions: {} });
		const aliceFreshPopular = makeNote('a-pop', 'alice', 2, { reactions: { '⭐': 20 } });

		const bobOlderQuiet = makeNote('b-quiet', 'bob', 6, { reactions: {} });
		const bobOlderPopular = makeNote('b-pop', 'bob', 10, { reactions: { '⭐': 8 }, renoteCount: 3 });

		const carolOlderRecent = makeNote('c-recent', 'carol', 8, { reactions: {} });

		const result = buildDigestWindow(
			[aliceFreshLatest, aliceFreshPopular, bobOlderQuiet, bobOlderPopular, carolOlderRecent],
			{
				nowMs: NOW,
				sinceMs: NOW - 24 * HOUR,
				untilMs: NOW,
				windowIndex: 0,
				myUserId: 'me',
			},
		);

		expect(result.entries).toHaveLength(3);
		// Alice is in the fresh zone (<4h) so she stays on top with her newest note.
		expect(result.entries[0].note.id).toBe('a-latest');
		expect(result.entries[0].moreNotes.map(n => n.id)).toEqual(['a-pop']);
		expect(result.entries[0].allNoteIds).toEqual(['a-latest', 'a-pop']);

		// Bob's older popular note is picked as his representative and gently boosted ahead of Carol.
		expect(result.entries[1].note.id).toBe('b-pop');
		expect(result.entries[1].moreNotes.map(n => n.id)).toEqual(['b-quiet']);
		expect(result.entries[2].note.id).toBe('c-recent');
	});

	test('collapses self-reply threads under the root note and includes child ids in allNoteIds', () => {
		const root = makeNote('t1', 'alice', 5, { reactions: { '👍': 2 } });
		const part2 = makeNote('t2', 'alice', 4.9, { replyId: 't1', reply: root, reactions: { '👍': 5 } });
		const part3 = makeNote('t3', 'alice', 4.8, { replyId: 't2', reply: part2 });

		const result = buildDigestWindow([part3, part2, root], {
			nowMs: NOW,
			sinceMs: NOW - 24 * HOUR,
			untilMs: NOW,
			windowIndex: 0,
		});

		expect(result.entries).toHaveLength(1);
		expect(result.entries[0].note.id).toBe('t1');
		expect(result.entries[0].moreNotes).toEqual([]);
		expect(new Set(result.entries[0].allNoteIds)).toEqual(new Set(['t1', 't2', 't3']));
	});

	test('excludes self-replies that follow up on a reply to another user', () => {
		const bobPost = makeNote('bob-1', 'bob', 6);
		const aliceReplyToBob = makeNote('alice-r1', 'alice', 5, { replyId: 'bob-1', reply: bobPost });
		const aliceFollowUp = makeNote('alice-r2', 'alice', 4.5, { replyId: 'alice-r1', reply: aliceReplyToBob });
		const aliceOriginal = makeNote('alice-orig', 'alice', 3);

		const result = buildDigestWindow([aliceOriginal, aliceFollowUp, aliceReplyToBob, bobPost], {
			nowMs: NOW,
			sinceMs: NOW - 24 * HOUR,
			untilMs: NOW,
			windowIndex: 0,
		});

		const aliceEntry = result.entries.find(entry => entry.userId === 'alice');
		expect(aliceEntry?.note.id).toBe('alice-orig');
		expect(aliceEntry?.moreNotes).toEqual([]);
	});

	test('excludes seen notes and interacted notes unless includeSeen is enabled', () => {
		const alice1 = makeNote('a1', 'alice', 2);
		const alice2 = makeNote('a2', 'alice', 6);
		const bob1 = makeNote('b1', 'bob', 3);
		const carolReacted = makeNote('c1', 'carol', 2, { myReaction: '🌟' });
		const daveFavorited = makeNote('d1', 'dave', 2, { isFavorited: true });

		const seenIds = new Set(['a1', 'a2']);
		const filtered = buildDigestWindow([alice1, alice2, bob1, carolReacted, daveFavorited], {
			nowMs: NOW,
			sinceMs: NOW - 24 * HOUR,
			untilMs: NOW,
			windowIndex: 0,
			seenIds,
		});
		expect(filtered.entries.map(entry => entry.userId)).toEqual(['bob']);

		const shown = buildDigestWindow([alice1, alice2, bob1, carolReacted, daveFavorited], {
			nowMs: NOW,
			sinceMs: NOW - 24 * HOUR,
			untilMs: NOW,
			windowIndex: 0,
			seenIds,
			includeSeen: true,
		});
		expect(shown.entries.map(entry => entry.userId)).toEqual(['dave', 'carol', 'alice', 'bob']);
	});
});

describe('digest-seen store', () => {
	test('times out a registry read that never resolves', async () => {
		vi.useFakeTimers();
		try {
			const getAll = vi.fn(() => new Promise<Record<string, unknown>>(() => {}));
			const store = createDigestSeenStore({
				userId: 'me',
				api: { getAll, set: vi.fn(), remove: vi.fn() },
				storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
				syncTimeoutMs: 50,
			});

			const sync = store.syncFromRemote();
			await vi.advanceTimersByTimeAsync(50);
			await expect(sync).resolves.toEqual(new Set());
			expect(getAll).toHaveBeenCalledWith(DIGEST_REGISTRY_SCOPE);
			expect(store.getSnapshot().size).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	test('merges an existing remote bucket before the first write', async () => {
		const key = formatUtcDayKey(NOW);
		const set = vi.fn(async () => {});
		const getAll = vi.fn()
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce({ [key]: ['a'] });
		const store = createDigestSeenStore({
			userId: 'me',
			api: { getAll, set, remove: vi.fn() },
			storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
			now: () => NOW,
		});

		store.markSeen(['b']);
		await store.flush();
		expect(set).not.toHaveBeenCalled();
		await store.flush();
		expect(set).toHaveBeenCalledExactlyOnceWith(DIGEST_REGISTRY_SCOPE, key, ['a', 'b']);
		expect(store.getSnapshot()).toEqual(new Set(['a', 'b']));
	});

	test('bounds waiting for a stuck write and retries the dirty key', async () => {
		vi.useFakeTimers();
		try {
			const set = vi.fn()
				.mockImplementationOnce(() => new Promise<void>(() => {}))
				.mockResolvedValueOnce(undefined);
			const getAll = vi.fn().mockRejectedValue({ code: 'NO_SUCH_KEY' });
			const store = createDigestSeenStore({
				userId: 'me',
				api: { getAll, set, remove: vi.fn() },
				storage: { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() },
				now: () => NOW,
				syncTimeoutMs: 50,
			});

			store.markSeen(['b']);
			const bounded = store.flush({ timeoutMs: 10 });
			await vi.advanceTimersByTimeAsync(10);
			await bounded;
			expect(set).toHaveBeenCalledTimes(1);

			await vi.advanceTimersByTimeAsync(40);
			await store.flush();
			expect(getAll).toHaveBeenCalledTimes(1);
			expect(set.mock.calls).toEqual([
				[DIGEST_REGISTRY_SCOPE, formatUtcDayKey(NOW), ['b']],
				[DIGEST_REGISTRY_SCOPE, formatUtcDayKey(NOW), ['b']],
			]);
		} finally {
			vi.useRealTimers();
		}
	});

	test('paces removal, retries a rate limit once, and reports failed keys', async () => {
		vi.useFakeTimers();
		try {
			const first = 'seen:2026-12-21';
			const second = formatUtcDayKey(NOW);
			const getAll = vi.fn().mockResolvedValue({ [first]: ['a'], [second]: ['b'] });
			const remove = vi.fn()
				.mockRejectedValueOnce({ code: 'RATE_LIMIT_EXCEEDED' })
				.mockResolvedValueOnce(undefined)
				.mockRejectedValueOnce(new Error('offline'));
			const removeItem = vi.fn();
			const store = createDigestSeenStore({
				userId: 'me',
				api: { getAll, set: vi.fn(), remove },
				storage: { getItem: () => null, setItem: vi.fn(), removeItem },
				now: () => NOW,
			});

			await store.syncFromRemote();
			const clear = store.clearAll();
			expect(store.getSnapshot().size).toBe(0);
			expect(removeItem).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1199);
			expect(remove).toHaveBeenCalledExactlyOnceWith(DIGEST_REGISTRY_SCOPE, first);
			await vi.advanceTimersByTimeAsync(1);
			expect(remove).toHaveBeenCalledTimes(2);
			expect(remove).toHaveBeenLastCalledWith(DIGEST_REGISTRY_SCOPE, first);
			await vi.advanceTimersByTimeAsync(549);
			expect(remove).toHaveBeenCalledTimes(2);
			await vi.advanceTimersByTimeAsync(1);
			expect(remove).toHaveBeenLastCalledWith(DIGEST_REGISTRY_SCOPE, second);
			await expect(clear).resolves.toEqual({ ok: false, failedKeys: [second] });
		} finally {
			vi.useRealTimers();
		}
	});

	test('formats and expires UTC day keys cleanly', () => {
		expect(formatUtcDayKey(NOW)).toBe('seen:2026-12-22');
		expect(isExpiredDayKey('seen:2026-12-20', NOW, 14)).toBe(false);
		expect(isExpiredDayKey('seen:2026-12-01', NOW, 14)).toBe(true);
	});

	test('syncs with i/registry, prunes expired keys, merges realtime updates, and clears all', async () => {
		const mem = new Map<string, string>();
		const remote = new Map<string, unknown>([
			['seen:2026-12-21', ['remote-1']],
			['seen:2026-11-01', ['expired-1']],
		]);
		const api = {
			getAll: vi.fn(async () => Object.fromEntries(remote.entries())),
			set: vi.fn(async (_scope: string[], key: string, value: string[]) => {
				remote.set(key, value);
			}),
			remove: vi.fn(async (_scope: string[], key: string) => {
				remote.delete(key);
			}),
		};
		const storage = {
			getItem: (k: string) => mem.get(k) ?? null,
			setItem: (k: string, v: string) => { mem.set(k, v); },
			removeItem: (k: string) => { mem.delete(k); },
		};

		const store = createDigestSeenStore({
			userId: 'me',
			api,
			storage,
			now: () => NOW,
			debounceMs: 50,
			removeDelayMs: 0,
		});

		await expect(store.syncFromRemote()).resolves.toEqual(new Set(['remote-1']));
		expect(store.hasSeen('remote-1')).toBe(true);
		expect(store.hasSeen('expired-1')).toBe(false);
		expect(api.remove).toHaveBeenCalledWith(DIGEST_REGISTRY_SCOPE, 'seen:2026-11-01');

		store.markSeen(['local-1', 'local-2']);
		await store.flush();
		expect(api.set).toHaveBeenCalledWith(DIGEST_REGISTRY_SCOPE, 'seen:2026-12-22', ['local-1', 'local-2']);

		expect(store.applyRegistryUpdate({
			scope: DIGEST_REGISTRY_SCOPE,
			key: 'seen:2026-12-22',
			value: ['other-device-1'],
		})).toBe(true);
		expect(store.hasSeen('other-device-1')).toBe(true);

		await expect(store.clearAll()).resolves.toEqual({ ok: true, failedKeys: [] });
		expect(store.getSnapshot().size).toBe(0);
		expect(api.remove).toHaveBeenCalledWith(DIGEST_REGISTRY_SCOPE, 'seen:2026-12-22');
		expect(api.remove).toHaveBeenCalledWith(DIGEST_REGISTRY_SCOPE, 'seen:2026-12-21');
		store.dispose();
	});
});
