/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import * as Misskey from 'misskey-js';
import { groupRenotes, RENOTE_GROUP_LIMIT } from '@/utility/group-renotes.js';

function makeNote(id: string, userId: string, options: Record<string, unknown> = {}): Misskey.entities.Note {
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
		...options,
	} as unknown as Misskey.entities.Note;
}

function makeRenote(id: string, userId: string, targetId: string, options: Record<string, unknown> = {}): Misskey.entities.Note {
	return makeNote(id, userId, {
		renoteId: targetId,
		renote: makeNote(targetId, 'author'),
		...options,
	});
}

describe('groupRenotes', () => {
	test('groups separated pure renotes in first-seen order without hiding the original note', () => {
		const firstAlice = makeRenote('renote-a1', 'alice', 'target-a');
		const targetB = makeNote('target-b', 'author-b');
		const bob = makeRenote('renote-b1', 'bob', 'target-a');
		const secondAlice = makeRenote('renote-a2', 'alice', 'target-a');
		const originalA = makeNote('target-a', 'author-a');

		const groups = groupRenotes([firstAlice, targetB, bob, secondAlice, originalA], true);

		expect(groups.map(group => group.id)).toEqual(['renote-a1', 'target-b', 'target-a']);
		expect(groups[0]).toMatchObject({ id: 'renote-a1', note: firstAlice, renotes: [firstAlice, bob] });
		expect(groups[1]).toMatchObject({ id: 'target-b', note: targetB, renotes: [] });
		expect(groups[2]).toMatchObject({ id: 'target-a', note: originalA, renotes: [] });
	});

	test.each([
		['text', { text: 'A quote' }],
		['attachment', { fileIds: ['file-id'] }],
		['poll', { poll: { choices: [] } }],
		['content warning', { cw: 'Spoiler' }],
	])('does not merge a quote renote with target when it has %s', (_label, options) => {
		const quote = makeRenote('quote-id', 'quoter', 'target-id', options);
		const target = makeNote('target-id', 'author');

		const groups = groupRenotes([quote, target], true);

		expect(groups.map(group => group.id)).toEqual(['quote-id', 'target-id']);
		expect(groups[0]).toMatchObject({ note: quote, renotes: [] });
	});

	test('keeps an original post separate from its pure renotes and preserves ad markers', () => {
		const original = makeNote('target-id', 'author');
		const firstRenote = makeRenote('renote-1', 'booster-1', 'target-id');
		const secondRenote = makeRenote('renote-2', 'booster-2', 'target-id') as Misskey.entities.Note & { _shouldInsertAd_?: boolean };
		secondRenote._shouldInsertAd_ = true;

		expect(groupRenotes([original, firstRenote, secondRenote], true)).toEqual([
			{
				id: 'target-id',
				note: original,
				renotes: [],
				shouldInsertAd: false,
			},
			{
				id: 'renote-1',
				note: firstRenote,
				renotes: [firstRenote, secondRenote],
				shouldInsertAd: true,
			},
		]);
	});

	test('keeps each raw note and its own id when grouping is disabled', () => {
		const original = makeNote('target-id', 'author');
		const renote = makeRenote('renote-id', 'booster', 'target-id') as Misskey.entities.Note & { _shouldInsertAd_?: boolean };
		renote._shouldInsertAd_ = true;

		expect(groupRenotes([original, renote], false)).toEqual([
			{ id: 'target-id', note: original, renotes: [], shouldInsertAd: false },
			{ id: 'renote-id', note: renote, renotes: [], shouldInsertAd: true },
		]);
	});

	test('recomputes groups from the current input after insertion or deletion', () => {
		const renote = makeRenote('renote-id', 'booster', 'target-id');
		const original = makeNote('target-id', 'author');

		expect(groupRenotes([renote], true)).toHaveLength(1);
		expect(groupRenotes([renote, original], true)).toEqual([
			{ id: 'renote-id', note: renote, renotes: [renote], shouldInsertAd: false },
			{ id: 'target-id', note: original, renotes: [], shouldInsertAd: false },
		]);
		expect(groupRenotes([original], true)).toEqual([{
			id: 'target-id', note: original, renotes: [], shouldInsertAd: false,
		}]);
	});

	test('does not mutate the notes or add fields to them', () => {
		const renote = makeRenote('renote-id', 'booster', 'target-id');
		const original = makeNote('target-id', 'author');
		const notes = [renote, original];
		const before = structuredClone(notes);

		groupRenotes(notes, true);

		expect(notes).toEqual(before);
		expect(renote).not.toHaveProperty('_shouldInsertAd_');
		expect(original).not.toHaveProperty('renotes');
	});

	test('merges across ordinary posts while the target remains among 100 boosted targets', () => {
		const first = makeRenote('first', 'alice', 'target');
		const otherBoosts = Array.from({ length: RENOTE_GROUP_LIMIT - 1 }, (_, i) => makeRenote(`boost-${i}`, 'bob', `target-${i}`));
		const ordinaryPosts = Array.from({ length: 150 }, (_, i) => makeNote(`ordinary-${i}`, 'author'));
		const last = makeRenote('last', 'carol', 'target');
		const groups = groupRenotes([first, ...otherBoosts, ...ordinaryPosts, last], true);
		expect(groups[0].renotes).toEqual([first, last]);
		expect(groups).toHaveLength(RENOTE_GROUP_LIMIT + ordinaryPosts.length);
	});

	test('uses the boost scope rather than elapsed time or the target publication date', () => {
		const first = makeRenote('first', 'alice', 'target', { createdAt: '2026-11-04T12:00:00Z' });
		const older = makeRenote('older', 'bob', 'target', { createdAt: '2026-10-01T12:00:00Z' });
		const groups = groupRenotes([first, older], true);
		expect(groups).toHaveLength(1);
		expect(groups[0].renotes).toEqual([first, older]);
	});

	test('shows a new group when a target falls outside the 100-target memory', () => {
		const first = makeRenote('first', 'alice', 'target');
		const otherBoosts = Array.from({ length: RENOTE_GROUP_LIMIT }, (_, i) => makeRenote(`boost-${i}`, 'bob', `target-${i}`));
		const last = makeRenote('last', 'carol', 'target');
		const groups = groupRenotes([first, ...otherBoosts, last], true);
		expect(groups[0].renotes).toEqual([first]);
		expect(groups.at(-1)?.renotes).toEqual([last]);
		expect(new Set(groups.map(group => group.id)).size).toBe(groups.length);
	});

	test('repeated boosts do not renew the scope and keep distant groups separate', () => {
		const first = makeRenote('first', 'alice', 'target');
		const otherBoosts = Array.from({ length: RENOTE_GROUP_LIMIT }, (_, i) => makeRenote(`boost-${i}`, 'bob', `target-${i}`));
		const repeated = makeRenote('repeated', 'carol', 'target');
		const last = makeRenote('last', 'dave', 'target');
		const groups = groupRenotes([first, ...otherBoosts.slice(0, -1), repeated, otherBoosts.at(-1)!, last], true);
		expect(groups[0].renotes).toEqual([first, repeated]);
		expect(groups.at(-1)?.renotes).toEqual([last]);
	});

	test('does not merge a distant original with its first boost after 100 other targets', () => {
		const original = makeNote('original', 'alice');
		const otherBoosts = Array.from({ length: RENOTE_GROUP_LIMIT }, (_, i) => makeRenote(`boost-${i}`, 'bob', `target-${i}`));
		const last = makeRenote('last', 'carol', original.id);
		const groups = groupRenotes([original, ...otherBoosts, last], true);
		expect(groups[0].renotes).toEqual([]);
		expect(groups.at(-1)?.renotes).toEqual([last]);
	});
});
