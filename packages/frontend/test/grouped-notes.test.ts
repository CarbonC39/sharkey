/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { render as mount } from '@testing-library/vue';
import type { Ref } from 'vue';
import type * as Misskey from 'misskey-js';

const mocks = vi.hoisted(() => ({
	preferences: { groupRenotes: true },
	send: vi.fn(),
	on: vi.fn(),
	off: vi.fn(),
	handlers: new Map<string, (...args: unknown[]) => void>(),
}));

vi.mock('@/preferences.js', async () => {
	const { reactive } = await import('vue');
	return { prefer: { s: reactive(mocks.preferences) } };
});

vi.mock('@/i.js', () => ({ $i: { id: 'logged-in-user' } }));

vi.mock('@/stream.js', () => ({
	useStream: () => ({
		send: mocks.send,
		on: (event: string, handler: (...args: unknown[]) => void) => {
			mocks.on(event, handler);
			mocks.handlers.set(event, handler);
		},
		off: (event: string, handler: (...args: unknown[]) => void) => {
			mocks.off(event, handler);
			if (mocks.handlers.get(event) === handler) mocks.handlers.delete(event);
		},
	}),
}));

import { prefer } from '@/preferences.js';
import { useGroupedNotes } from '@/use/use-grouped-notes.js';

function makeNote(id: string, userId: string): Misskey.entities.Note {
	return {
		id,
		userId,
		renoteId: null,
		renote: null,
		replyId: null,
		reply: null,
		text: null,
		cw: null,
		fileIds: [],
		files: [],
		poll: null,
	} as unknown as Misskey.entities.Note;
}

function makeRenote(id: string, userId: string, targetId: string): Misskey.entities.Note {
	return {
		...makeNote(id, userId),
		renoteId: targetId,
		renote: makeNote(targetId, 'author'),
	};
}

type TestPaging = {
	items: Map<string, Misskey.entities.Note>;
	queue: Map<string, Misskey.entities.Note>;
};

function makeHarness(notes: Misskey.entities.Note[], queued: Misskey.entities.Note[] = []) {
	const page: TestPaging = {
		items: new Map(notes.map(note => [note.id, note])),
		queue: new Map(queued.map(note => [note.id, note])),
	};
	let paging!: Ref<TestPaging>;
	let grouped!: ReturnType<typeof useGroupedNotes>;
	const component = defineComponent({
		setup() {
			paging = ref(page);
			grouped = useGroupedNotes(paging as unknown as Parameters<typeof useGroupedNotes>[0]);
			return () => h('div');
		},
	});
	const wrapper = mount(component);
	return { paging, grouped, wrapper };
}

describe('useGroupedNotes', () => {
	beforeEach(() => {
		prefer.s.groupRenotes = true;
		mocks.send.mockClear();
		mocks.on.mockClear();
		mocks.off.mockClear();
		mocks.handlers.clear();
	});

	afterEach(() => {
		vi.clearAllMocks();
		mocks.handlers.clear();
	});

	test('groups a warm page without hiding the original note and reacts to incoming wrappers and preference changes', async () => {
		const first = makeRenote('renote-1', 'alice', 'target');
		const second = makeRenote('renote-2', 'bob', 'target');
		const original = makeNote('target', 'author');
		const { paging, grouped, wrapper } = makeHarness([first, second, original]);

		expect(grouped.value).toHaveLength(2);
		expect(grouped.value[0]).toMatchObject({ note: first, renotes: [first, second] });
		expect(grouped.value[1]).toMatchObject({ note: original, renotes: [] });

		const arriving = makeRenote('renote-3', 'carol', 'target');
		paging.value.items.set(arriving.id, arriving);
		await nextTick();
		expect(grouped.value).toHaveLength(2);
		expect(grouped.value[0].renotes.map(note => note.id)).toEqual([first.id, second.id, arriving.id]);

		prefer.s.groupRenotes = false;
		await nextTick();
		expect(grouped.value.map(group => group.id)).toEqual(['renote-1', 'renote-2', 'target', 'renote-3']);
		expect(grouped.value.every(group => group.renotes.length === 0)).toBe(true);

		prefer.s.groupRenotes = true;
		await nextTick();
		expect(grouped.value).toHaveLength(2);
		expect(grouped.value[0].renotes.map(note => note.id)).toEqual([first.id, second.id, arriving.id]);
		expect(grouped.value[1]).toMatchObject({ note: original, renotes: [] });
		wrapper.unmount();
	});

	test('removes a deleted hidden renote and its author from the group', async () => {
		const alice = makeRenote('renote-alice', 'alice', 'target');
		const bob = makeRenote('renote-bob', 'bob', 'target');
		const { grouped, wrapper } = makeHarness([alice, bob]);

		mocks.handlers.get('noteUpdated')?.({ type: 'deleted', id: 'renote-bob' });
		await nextTick();

		expect(grouped.value[0].renotes.map(note => note.id)).toEqual([alice.id]);
		expect(grouped.value[0].note.id).toBe(alice.id);
		wrapper.unmount();
	});

	test('reveals the next wrapper when the representative wrapper is deleted', async () => {
		const first = makeRenote('renote-first', 'alice', 'target');
		const next = makeRenote('renote-next', 'bob', 'target');
		const { grouped, wrapper } = makeHarness([first, next]);

		mocks.handlers.get('noteUpdated')?.({ type: 'deleted', id: first.id });
		await nextTick();

		expect(grouped.value[0].note.id).toBe(next.id);
		expect(grouped.value[0].renotes.map(note => note.id)).toEqual([next.id]);
		wrapper.unmount();
	});

	test('deleting the target removes its wrappers from both items and queue', async () => {
		const wrapperInItems = makeRenote('renote-items', 'alice', 'target');
		const original = makeNote('target', 'author');
		const wrapperInQueue = makeRenote('renote-queue', 'bob', 'target');
		const unrelated = makeNote('unrelated', 'other');
		const { paging, grouped, wrapper } = makeHarness([wrapperInItems, original], [wrapperInQueue, unrelated]);

		mocks.handlers.get('noteUpdated')?.({ type: 'deleted', id: 'target' });
		await nextTick();

		expect(paging.value.items.has(wrapperInItems.id)).toBe(false);
		expect(paging.value.items.has(original.id)).toBe(false);
		expect(paging.value.queue.has(wrapperInQueue.id)).toBe(false);
		expect(paging.value.queue.has(unrelated.id)).toBe(true);
		expect(grouped.value).toEqual([]);
		wrapper.unmount();
	});

	test('tracks subscriptions across page updates, toggle, reconnect, and unmount', async () => {
		const first = makeRenote('renote-first', 'alice', 'target');
		const { paging, wrapper } = makeHarness([first]);
		await nextTick();
		expect(mocks.send.mock.calls).toEqual([
			['s', { id: first.id }],
			['s', { id: 'target' }],
		]);

		mocks.handlers.get('_connected_')?.();
		expect(mocks.send.mock.calls.slice(-2)).toEqual([
			['s', { id: first.id }],
			['s', { id: 'target' }],
		]);

		const second = makeRenote('renote-second', 'bob', 'target');
		paging.value.items.set(second.id, second);
		await nextTick();
		expect(mocks.send).toHaveBeenLastCalledWith('s', { id: second.id });

		paging.value.items.delete(first.id);
		await nextTick();
		expect(mocks.send).toHaveBeenLastCalledWith('un', { id: first.id });

		prefer.s.groupRenotes = false;
		await nextTick();
		expect(mocks.send.mock.calls.slice(-2)).toEqual([
			['un', { id: second.id }],
			['un', { id: 'target' }],
		]);

		prefer.s.groupRenotes = true;
		await nextTick();
		expect(mocks.send.mock.calls.slice(-2)).toEqual([
			['s', { id: second.id }],
			['s', { id: 'target' }],
		]);

		wrapper.unmount();
		expect(mocks.off).toHaveBeenCalledWith('noteUpdated', expect.any(Function));
		expect(mocks.off).toHaveBeenCalledWith('_connected_', expect.any(Function));
		expect(mocks.send.mock.calls.slice(-2)).toEqual([
			['un', { id: second.id }],
			['un', { id: 'target' }],
		]);
	});

	test('subscribes to queued renotes within the limit and removes deleted ones', async () => {
		const visible = Array.from({ length: 253 }, (_, i) => makeNote(`visible-${i}`, 'author'));
		const queued = makeRenote('queued', 'alice', 'target');
		const duplicateTarget = makeRenote('duplicate-target', 'bob', 'target');
		const overflow = makeRenote('overflow', 'carol', 'other-target');
		const { paging, wrapper } = makeHarness(visible, [queued, duplicateTarget, overflow]);
		await nextTick();

		const subscribed = new Set<string>();
		let processed = 0;
		const trackSubscriptions = () => {
			for (const [type, { id }] of mocks.send.mock.calls.slice(processed)) {
				if (type === 's') subscribed.add(id);
				if (type === 'un') subscribed.delete(id);
				expect(subscribed.size).toBeLessThanOrEqual(256);
			}
			processed = mocks.send.mock.calls.length;
		};
		trackSubscriptions();
		expect([...subscribed]).toEqual([...visible.map(note => note.id), queued.id, 'target', duplicateTarget.id]);

		mocks.handlers.get('noteUpdated')?.({ type: 'deleted', id: queued.id });
		await nextTick();

		trackSubscriptions();
		expect(paging.value.queue.has(queued.id)).toBe(false);
		expect(subscribed.has(queued.id)).toBe(false);
		expect(subscribed.has('target')).toBe(true);
		expect(subscribed.has(overflow.id)).toBe(true);
		wrapper.unmount();
	});
});
