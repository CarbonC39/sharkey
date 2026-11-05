/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import * as Misskey from 'misskey-js';
import { groupRenotes } from '@/utility/group-renotes.js';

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
	test('groups separated pure renotes in first-seen order, keeping the first wrapper and deduplicating users', () => {
		const firstAlice = makeRenote('renote-a1', 'alice', 'target-a');
		const targetB = makeNote('target-b', 'author-b');
		const bob = makeRenote('renote-b1', 'bob', 'target-a');
		const secondAlice = makeRenote('renote-a2', 'alice', 'target-a');
		const originalA = makeNote('target-a', 'author-a');

		const groups = groupRenotes([firstAlice, targetB, bob, secondAlice, originalA], true);

		expect(groups.map(group => group.id)).toEqual(['target-a', 'target-b']);
		expect(groups[0]).toMatchObject({ id: 'target-a', note: firstAlice, renotes: [firstAlice, bob] });
		expect(groups[1]).toMatchObject({ id: 'target-b', note: targetB, renotes: [] });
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

	test('merges an original post with its pure renotes and combines ad markers', () => {
		const original = makeNote('target-id', 'author');
		const renote = makeRenote('renote-id', 'booster', 'target-id') as Misskey.entities.Note & { _shouldInsertAd_?: boolean };
		renote._shouldInsertAd_ = true;

		expect(groupRenotes([original, renote], true)).toEqual([{
			id: 'target-id',
			note: original,
			renotes: [renote],
			shouldInsertAd: true,
		}]);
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
		expect(groupRenotes([renote, original], true)[0].renotes).toEqual([renote]);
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
});
