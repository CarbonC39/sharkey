/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as assert from 'assert';
import { expect, jest } from '@jest/globals';
import { ReactionService, normalize, convertLegacyReactions, decodeReaction } from '@/core/ReactionService.js';
import { IdentifiableError } from '@/misc/identifiable-error.js';
import type { MiEmoji, MiNote, MiNoteReaction, MiUser } from '@/models/_.js';

function setupReaction(overrides: Partial<MiEmoji> = {}, alreadyUsed = false, previousReaction?: MiNoteReaction) {
	const emoji = {
		name: 'cat',
		host: null,
		localOnly: false,
		isSensitive: false,
		roleIdsThatCanBeUsedThisEmojiAsReaction: [],
		...overrides,
	};
	let storedReaction = previousReaction;
	const query = {
		insert: () => query,
		values: jest.fn((record: MiNoteReaction) => {
			storedReaction ??= record;
			return query;
		}),
		orIgnore: () => query,
		execute: async () => {},
		select: () => query,
		where: () => query,
		getOneOrFail: async () => storedReaction,
	};
	const manager = { createQueryBuilder: () => query };
	const transaction = jest.fn((run: (tem: typeof manager) => Promise<unknown>) => run(manager));
	const existsBy = jest.fn(async (_criteria: { noteId: string; reaction: string }) => alreadyUsed);
	const fetchMaybe = jest.fn(async (_key: string) => emoji);
	const deleteReaction = jest.fn();
	const service: ReactionService = Object.assign(Object.create(ReactionService.prototype), {
		meta: { enableReactionsBuffering: true },
		noteReactionsRepository: { existsBy },
		db: { transaction },
		utilityService: {
			toPunyNullable: (host?: string) => host ?? null,
			isSelfHost: (host: string) => host === 'self.example',
			isFederationAllowedHost: () => true,
			isMediaSilencedHost: () => false,
		},
		customEmojiService: { emojisByKeyCache: { fetchMaybe } },
		roleService: { getUserRoles: async () => [] },
		noteVisibilityService: { checkNoteVisibilityAsync: async () => ({ accessible: true }) },
		idService: { gen: () => 'new-reaction', parse: () => ({ date: new Date(0) }) },
		reactionsBufferingService: { create: jest.fn() },
		collapsedQueueService: { updateUserQueue: { enqueue: jest.fn() } },
		timeService: { now: Date.now(), date: new Date() },
		globalEventService: { publishNoteStream: jest.fn() },
		cacheService: { threadMutingsCache: { fetch: async () => new Set<string>() } },
		notificationService: { createNotification: jest.fn() },
		decodeReaction,
	});
	Object.defineProperty(service, 'delete', { value: deleteReaction });
	return { service, transaction, existsBy, fetchMaybe, deleteReaction, getStoredReaction: () => storedReaction };
}

describe('ReactionService', () => {
	describe('qualified custom reactions', () => {
		const remoteUser = { id: 'reactor', host: 'remote.example' } as MiUser;
		const localNote = { id: 'note', userId: 'author', userHost: null, emojis: ['cat'] } as MiNote;

		test.each([false, true])('canonicalizes a local emoji qualified with the self host (existing reaction: %s)', async alreadyUsed => {
			const { service, existsBy, fetchMaybe, getStoredReaction } = setupReaction({}, alreadyUsed);
			const note = alreadyUsed ? { ...localNote, emojis: [] } : localNote;

			await service.create(remoteUser, note, ':cat@self.example:');

			expect(existsBy).toHaveBeenCalledWith({ noteId: note.id, reaction: ':cat:' });
			expect(fetchMaybe).toHaveBeenCalledWith('cat');
			expect(getStoredReaction()?.reaction).toBe(':cat:');
		});

		test.each([
			{ reason: 'absent from the note', note: { ...localNote, emojis: [] }, emoji: {} },
			{ reason: 'local-only', note: localNote, emoji: { localOnly: true } },
			{ reason: 'sensitive', note: { ...localNote, reactionAcceptance: 'nonSensitiveOnly' as const }, emoji: { isSensitive: true } },
		])('falls back for a remote actor when the self-host emoji is $reason', async ({ note, emoji }) => {
			const { service, getStoredReaction } = setupReaction(emoji);
			await service.create(remoteUser, note, ':cat@self.example:');
			expect(getStoredReaction()?.reaction).toBe('❤');
		});

		test('rejects a local switch to a role-limited remote emoji before changing the previous reaction', async () => {
			const localUser = { id: 'reactor', host: null } as MiUser;
			const previous = { id: 'previous-reaction', noteId: localNote.id, userId: localUser.id, reaction: '🚀' };
			const emoji = { host: 'remote.example', roleIdsThatCanBeUsedThisEmojiAsReaction: ['required-role'] };
			const { service, transaction, deleteReaction, getStoredReaction } = setupReaction(emoji, true, previous);

			const result = service.create(localUser, localNote, ':cat@remote.example:');

			await expect(result).rejects.toBeInstanceOf(IdentifiableError);
			await expect(result).rejects.toMatchObject({ id: '4b8d19e5-5f93-4e28-9c6b-7b4372821e68' });
			expect(transaction).not.toHaveBeenCalled();
			expect(deleteReaction).not.toHaveBeenCalled();
			expect(getStoredReaction()).toEqual(previous);
		});
	});

	describe('normalize', () => {
		test('絵文字リアクションはそのまま', async () => {
			assert.strictEqual(normalize('👍'), '👍');
			assert.strictEqual(normalize('🍅'), '🍅');
		});

		test('既存のリアクションは絵文字化する pudding', async () => {
			assert.strictEqual(normalize('pudding'), '🍮');
		});

		test('既存のリアクションは絵文字化する like', async () => {
			assert.strictEqual(normalize('like'), '👍');
		});

		test('既存のリアクションは絵文字化する love', async () => {
			assert.strictEqual(normalize('love'), '❤');
		});

		test('既存のリアクションは絵文字化する laugh', async () => {
			assert.strictEqual(normalize('laugh'), '😆');
		});

		test('既存のリアクションは絵文字化する hmm', async () => {
			assert.strictEqual(normalize('hmm'), '🤔');
		});

		test('既存のリアクションは絵文字化する surprise', async () => {
			assert.strictEqual(normalize('surprise'), '😮');
		});

		test('既存のリアクションは絵文字化する congrats', async () => {
			assert.strictEqual(normalize('congrats'), '🎉');
		});

		test('既存のリアクションは絵文字化する angry', async () => {
			assert.strictEqual(normalize('angry'), '💢');
		});

		test('既存のリアクションは絵文字化する confused', async () => {
			assert.strictEqual(normalize('confused'), '😥');
		});

		test('既存のリアクションは絵文字化する rip', async () => {
			assert.strictEqual(normalize('rip'), '😇');
		});

		test('既存のリアクションは絵文字化する star', async () => {
			assert.strictEqual(normalize('star'), '⭐');
		});

		test('異体字セレクタ除去', async () => {
			assert.strictEqual(normalize('㊗️'), '㊗');
		});

		test('異体字セレクタ除去 必要なし', async () => {
			assert.strictEqual(normalize('㊗'), '㊗');
		});

		test('fallback - null', async () => {
			assert.strictEqual(normalize(null), '❤');
		});

		test('fallback - empty', async () => {
			assert.strictEqual(normalize(''), '❤');
		});

		test('fallback - unknown', async () => {
			assert.strictEqual(normalize('unknown'), '❤');
		});
	});

	describe('convertLegacyReactions', () => {
		test('空の入力に対しては何もしない', () => {
			const input = {};
			assert.deepStrictEqual(convertLegacyReactions(input), input);
		});

		test('Unicode絵文字リアクションを変換してしまわない', () => {
			const input = { '👍': 1, '🍮': 2 };
			assert.deepStrictEqual(convertLegacyReactions(input), input);
		});

		test('カスタム絵文字リアクションを変換してしまわない', () => {
			const input = { ':like@.:': 1, ':pudding@example.tld:': 2 };
			assert.deepStrictEqual(convertLegacyReactions(input), input);
		});

		test('文字列によるレガシーなリアクションを変換する', () => {
			const input = { 'like': 1, 'pudding': 2 };
			const output = { '👍': 1, '🍮': 2 };
			assert.deepStrictEqual(convertLegacyReactions(input), output);
		});

		test('host部分が省略されたレガシーなカスタム絵文字リアクションを変換する', () => {
			const input = { ':custom_emoji:': 1 };
			const output = { ':custom_emoji@.:': 1 };
			assert.deepStrictEqual(convertLegacyReactions(input), output);
		});

		test('「0個のリアクション」情報を削除する', () => {
			const input = { 'angry': 0 };
			const output = {};
			assert.deepStrictEqual(convertLegacyReactions(input), output);
		});

		test('host部分の有無によりデコードすると同じ表記になるカスタム絵文字リアクションの個数情報を正しく足し合わせる', () => {
			const input = { ':custom_emoji:': 1, ':custom_emoji@.:': 2 };
			const output = { ':custom_emoji@.:': 3 };
			assert.deepStrictEqual(convertLegacyReactions(input), output);
		});
	});
});
