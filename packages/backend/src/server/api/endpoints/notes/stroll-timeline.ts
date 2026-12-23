/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Brackets, In } from 'typeorm';
import { Inject, Injectable } from '@nestjs/common';
import type {
	FollowingsRepository,
	NoteFavoritesRepository,
	NoteReactionsRepository,
	NotesRepository,
	UserProfilesRepository,
	UsersRepository,
} from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { MiNote } from '@/models/Note.js';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { DI } from '@/di-symbols.js';
import { RegistryApiService } from '@/core/RegistryApiService.js';
import { QueryService } from '@/core/QueryService.js';
import { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import { IdService } from '@/core/IdService.js';
import { UserService } from '@/core/UserService.js';
import { TimeService } from '@/global/TimeService.js';
import {
	extractValidDigestSeenIds,
	matchesTargetLang,
	normalizeProfileLang,
	paginateStrollResults,
	rankStrollCandidates,
	type StrollCandidateInput,
	type StrollRankingMode,
	type StrollScope,
} from '@/core/stroll-ranking.js';

const RECENT_CANDIDATE_CAP = 350;
const CIRCLE_USER_CAP = 500;
const COLD_START_LOCAL_USERS_CAP = 30;
const CIRCLE_NOTE_BOOST_CAP = 120;
const MY_RECENT_TAG_SOURCE_CAP = 30;

export const meta = {
	tags: ['notes'],

	requireCredential: true,
	kind: 'read:account',

	res: {
		type: 'array',
		optional: false, nullable: false,
		items: {
			type: 'object',
			optional: false, nullable: false,
			ref: 'Note',
		},
	},

	// 10 calls per 5 seconds
	limit: {
		duration: 1000 * 5,
		max: 10,
	},
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		limit: { type: 'integer', minimum: 1, maximum: 50, default: 15 },
		offset: { type: 'integer', minimum: 0, maximum: 500, default: 0 },
		excludeIds: { type: 'array', items: { type: 'string', format: 'misskey:id' }, maxItems: 300, default: [] },
		scope: { type: 'string', enum: ['all', 'remote', 'local'], default: 'all' },
		unfollowedOnly: { type: 'boolean', default: true },
		rankingMode: { type: 'string', enum: ['balanced', 'popular'], default: 'balanced' },
		matchProfileLang: { type: 'boolean', default: true },
		windowDays: { type: 'integer', minimum: 1, maximum: 14, default: 3 },
		withBots: { type: 'boolean', default: false },
		withFiles: { type: 'boolean', default: false },
		showSeen: { type: 'boolean', default: false },
		deprioritizeIds: { type: 'array', items: { type: 'string', format: 'misskey:id' }, maxItems: 200, default: [] },
	},
	required: [],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(
		@Inject(DI.notesRepository)
		private readonly notesRepository: NotesRepository,

		@Inject(DI.noteReactionsRepository)
		private readonly noteReactionsRepository: NoteReactionsRepository,

		@Inject(DI.noteFavoritesRepository)
		private readonly noteFavoritesRepository: NoteFavoritesRepository,

		@Inject(DI.followingsRepository)
		private readonly followingsRepository: FollowingsRepository,

		@Inject(DI.usersRepository)
		private readonly usersRepository: UsersRepository,

		@Inject(DI.userProfilesRepository)
		private readonly userProfilesRepository: UserProfilesRepository,

		private readonly noteEntityService: NoteEntityService,
		private readonly queryService: QueryService,
		private readonly idService: IdService,
		private readonly userService: UserService,
		private readonly timeService: TimeService,
		private readonly registryApiService: RegistryApiService,
	) {
		super(meta, paramDef, async (ps, me, accessToken) => {
			this.userService.markUserActive(me);

			const nowMs = this.timeService.now;
			const sinceMs = nowMs - ps.windowDays * 24 * 3600_000;
			const sinceId = this.idService.gen(sinceMs);

			const [meProfile, circleFollowings] = await Promise.all([
				ps.matchProfileLang
					? this.userProfilesRepository.findOne({ where: { userId: me.id }, select: { userId: true, lang: true } })
					: Promise.resolve(null),
				this.followingsRepository.find({
					where: { followerId: me.id },
					select: { followeeId: true },
					order: { id: 'DESC' },
					take: CIRCLE_USER_CAP,
				}),
			]);

			const targetLang = ps.matchProfileLang ? normalizeProfileLang(meProfile?.lang) : null;

			// Use viewer's following circle; for newcomers (< 3 follows), fall back to active local users.
			let circleUserIds = circleFollowings.map(f => f.followeeId);
			if (circleUserIds.length < 3) {
				const localActive = await this.usersRepository.createQueryBuilder('u')
					.select(['u.id'])
					.where('u.host IS NULL')
					.andWhere('u.isSuspended = FALSE')
					.andWhere('u.isBot = FALSE')
					.andWhere('u.id != :meId', { meId: me.id })
					.orderBy('u.updatedAt', 'DESC', 'NULLS LAST')
					.take(COLD_START_LOCAL_USERS_CAP)
					.getMany();
				circleUserIds = Array.from(new Set([...circleUserIds, ...localActive.map(u => u.id)]));
			}

			// 1) Collect circle-interacted note IDs so friend-boosted/reacted posts stay in recall even with a relay.
			const circleNoteHits = new Map<string, number>();
			if (circleUserIds.length > 0) {
				const [circleRenotes, circleReactions] = await Promise.all([
					this.notesRepository.createQueryBuilder('r')
						.select('r.renoteId', 'noteId')
						.addSelect('COUNT(DISTINCT r.userId)', 'cnt')
						.where('r.id > :sinceId', { sinceId })
						.andWhere('r.userId IN (:...circleIds)', { circleIds: circleUserIds })
						.andWhere('r.renoteId IS NOT NULL')
						.groupBy('r.renoteId')
						.orderBy('cnt', 'DESC')
						.limit(CIRCLE_NOTE_BOOST_CAP)
						.getRawMany<{ noteId: string; cnt: string }>(),
					this.noteReactionsRepository.createQueryBuilder('nr')
						.select('nr.noteId', 'noteId')
						.addSelect('COUNT(DISTINCT nr.userId)', 'cnt')
						.where('nr.id > :sinceId', { sinceId })
						.andWhere('nr.userId IN (:...circleIds)', { circleIds: circleUserIds })
						.groupBy('nr.noteId')
						.orderBy('cnt', 'DESC')
						.limit(CIRCLE_NOTE_BOOST_CAP)
						.getRawMany<{ noteId: string; cnt: string }>(),
				]);

				for (const row of circleRenotes) {
					if (row.noteId) {
						circleNoteHits.set(row.noteId, (circleNoteHits.get(row.noteId) ?? 0) + Number(row.cnt) * 1.5);
					}
				}
				for (const row of circleReactions) {
					if (row.noteId) {
						circleNoteHits.set(row.noteId, (circleNoteHits.get(row.noteId) ?? 0) + Number(row.cnt));
					}
				}
			}

			const circleCandidateIds = Array.from(circleNoteHits.keys());

			// 2) Fetch recent public original notes + circle-interacted candidate notes with full safety filters.
			const [recentNotes, circleNotes, myTags] = await Promise.all([
				this.queryCandidateNotes(me, {
					sinceId,
					scope: ps.scope as StrollScope,
					unfollowedOnly: ps.unfollowedOnly,
					withBots: ps.withBots,
					withFiles: ps.withFiles,
					limit: RECENT_CANDIDATE_CAP,
				}),
				circleCandidateIds.length > 0
					? this.queryCandidateNotes(me, {
						sinceId,
						scope: ps.scope as StrollScope,
						unfollowedOnly: ps.unfollowedOnly,
						withBots: ps.withBots,
						withFiles: ps.withFiles,
						noteIds: circleCandidateIds,
						limit: CIRCLE_NOTE_BOOST_CAP,
					})
					: Promise.resolve([]),
				this.loadUserInterestTags(me.id, nowMs),
			]);

			const noteById = new Map<string, MiNote>();
			for (const note of [...circleNotes, ...recentNotes]) {
				if (!noteById.has(note.id)) {
					noteById.set(note.id, note);
				}
			}

			let allCandidates = Array.from(noteById.values());
			if (allCandidates.length === 0) return [];

			if (!ps.showSeen) {
				const candidateIds = allCandidates.map(n => n.id);
				const [seenItems, reactions, favorites, renotes] = await Promise.all([
					this.registryApiService.getAllItemsOfScope(me.id, accessToken != null ? accessToken.id : null, ['client', 'digest']),
					this.noteReactionsRepository.find({ where: { userId: me.id, noteId: In(candidateIds) }, select: { noteId: true } }),
					this.noteFavoritesRepository.find({ where: { userId: me.id, noteId: In(candidateIds) }, select: { noteId: true } }),
					this.notesRepository.createQueryBuilder('r')
						.select('r.renoteId', 'noteId')
						.where('r.userId = :meId', { meId: me.id })
						.andWhere('r.renoteId IN (:...candidateIds)', { candidateIds })
						.getRawMany<{ noteId: string }>(),
				]);

				const excludedIds = extractValidDigestSeenIds(seenItems, nowMs);
				for (const { noteId } of [...reactions, ...favorites, ...renotes]) {
					excludedIds.add(noteId);
				}
				allCandidates = allCandidates.filter(n => !excludedIds.has(n.id));
				if (allCandidates.length === 0) return [];
			}

			const candidateAuthorIds = Array.from(new Set(allCandidates.map(n => n.userId)));

			// 3) Batch-load 2-hop author follows and author profile languages (if language filter active).
			const [circleAuthorFollows, authorLangMap] = await Promise.all([
				circleUserIds.length > 0
					? this.followingsRepository.createQueryBuilder('f')
						.select('f.followeeId', 'userId')
						.addSelect('COUNT(DISTINCT f.followerId)', 'cnt')
						.where('f.followerId IN (:...circleIds)', { circleIds: circleUserIds })
						.andWhere('f.followeeId IN (:...authorIds)', { authorIds: candidateAuthorIds })
						.groupBy('f.followeeId')
						.getRawMany<{ userId: string; cnt: string }>()
					: Promise.resolve([]),
				targetLang != null
					? this.userProfilesRepository.find({
						where: { userId: In(candidateAuthorIds) },
						select: { userId: true, lang: true },
					}).then(rows => new Map(rows.map(r => [r.userId, r.lang])))
					: Promise.resolve(new Map<string, string | null>()),
			]);

			const authorFollowCounts = new Map<string, number>();
			for (const row of circleAuthorFollows) {
				authorFollowCounts.set(row.userId, Number(row.cnt));
			}

			// 4) Language filtering & scoring
			const inputs: StrollCandidateInput[] = [];
			for (const note of allCandidates) {
				if (targetLang != null) {
					const authorLang = authorLangMap.get(note.userId) ?? null;
					const noteBody = [note.cw, note.text].filter(Boolean).join(' ');
					if (!matchesTargetLang(targetLang, authorLang, noteBody)) {
						continue;
					}
				}

				const reactionsCount = Object.values(note.reactions).reduce(
					(sum, n) => sum + (Number.isFinite(n) ? n : 0),
					0,
				);

				let tagMatches = 0;
				if (myTags.size > 0 && Array.isArray(note.tags)) {
					for (const t of note.tags) {
						if (myTags.has(t.toLowerCase())) tagMatches++;
					}
				}

				inputs.push({
					id: note.id,
					userId: note.userId,
					createdAtMs: this.idService.parse(note.id).date.getTime(),
					reactionsCount,
					renoteCount: note.renoteCount,
					repliesCount: note.repliesCount,
					authorFollowersCount: note.user?.followersCount ?? 0,
					socialNoteHits: circleNoteHits.get(note.id) ?? 0,
					socialAuthorFollowers: authorFollowCounts.get(note.userId) ?? 0,
					tagMatches,
				});
			}

			const ranked = rankStrollCandidates(inputs, {
				nowMs,
				rankingMode: ps.rankingMode as StrollRankingMode,
				deprioritizeIds: ps.deprioritizeIds?.length ? new Set(ps.deprioritizeIds) : undefined,
			});

			const pageIds = paginateStrollResults(ranked, {
				limit: ps.limit,
				offset: ps.offset,
				excludeIds: new Set(ps.excludeIds),
			}).map(item => item.id);
			const pageNotes = pageIds
				.map(id => noteById.get(id))
				.filter((n): n is MiNote => n != null);

			if (pageNotes.length === 0) return [];
			return await this.noteEntityService.packMany(pageNotes, me);
		});
	}

	private async queryCandidateNotes(
		me: MiLocalUser,
		opts: {
			sinceId: string;
			scope: StrollScope;
			unfollowedOnly: boolean;
			withBots: boolean;
			withFiles: boolean;
			noteIds?: string[];
			limit: number;
		},
	): Promise<MiNote[]> {
		const query = this.notesRepository.createQueryBuilder('note')
			.innerJoinAndSelect('note.user', 'user')
			.leftJoinAndSelect('note.renote', 'renote')
			.leftJoinAndSelect('renote.user', 'renoteUser')
			.where('note.id > :sinceId', { sinceId: opts.sinceId })
			.andWhere('note.channelId IS NULL')
			.andWhere('note.visibility = :vis', { vis: 'public' })
			.andWhere('note.replyId IS NULL')
			.andWhere('note.userId != :meId', { meId: me.id })
			.andWhere(new Brackets(qb => {
				qb.where('note.renoteId IS NULL')
					.orWhere('note.text IS NOT NULL')
					.orWhere('note.cw IS NOT NULL')
					.orWhere('note."fileIds" != \'{}\'');
			}))
			.andWhere('user.isExplorable = TRUE')
			.andWhere('user.isLocked = FALSE')
			.andWhere('user.isSuspended = FALSE');

		if (opts.noteIds != null) {
			query.andWhere('note.id IN (:...noteIds)', { noteIds: opts.noteIds });
		}

		if (opts.scope === 'local') {
			query.andWhere('note.userHost IS NULL');
		} else if (opts.scope === 'remote') {
			query.andWhere('note.userHost IS NOT NULL');
		}

		if (opts.unfollowedOnly) {
			query.andWhere(
				'NOT EXISTS (SELECT 1 FROM "following" f WHERE f."followerId" = :meId AND f."followeeId" = note."userId")',
				{ meId: me.id },
			);
		}

		if (!opts.withBots) {
			query.andWhere('user.isBot = FALSE');
		}

		if (opts.withFiles) {
			query.andWhere('note."fileIds" != \'{}\'');
		}

		this.queryService.generateVisibilityQuery(query, me);
		this.queryService.generateBlockedHostQueryForNote(query);
		this.queryService.generateSuspendedUserQueryForNote(query);
		this.queryService.generateSilencedUserQueryForNotes(query, me);
		this.queryService.generateMutedUserQueryForNotes(query, me);
		this.queryService.generateBlockedUserQueryForNotes(query, me);
		this.queryService.generateMutedNoteThreadQuery(query, me);

		return await query
			.orderBy('note.id', 'DESC')
			.take(opts.limit)
			.getMany();
	}

	private async loadUserInterestTags(userId: string, nowMs: number): Promise<Set<string>> {
		const sinceId = this.idService.gen(nowMs - 30 * 24 * 3600_000);
		const [myNotes, reactedNotes] = await Promise.all([
			this.notesRepository.createQueryBuilder('n')
				.select(['n.id', 'n.tags'])
				.where('n.userId = :userId', { userId })
				.andWhere('n.id > :sinceId', { sinceId })
				.andWhere('n.tags != \'{}\'')
				.orderBy('n.id', 'DESC')
				.take(MY_RECENT_TAG_SOURCE_CAP)
				.getMany(),
			this.noteReactionsRepository.createQueryBuilder('nr')
				.innerJoin('nr.note', 'n')
				.select('n.tags', 'tags')
				.where('nr.userId = :userId', { userId })
				.andWhere('nr.id > :sinceId', { sinceId })
				.andWhere('n.tags != \'{}\'')
				.orderBy('nr.id', 'DESC')
				.limit(MY_RECENT_TAG_SOURCE_CAP)
				.getRawMany<{ tags: string[] }>(),
		]);

		const tags = new Set<string>();
		for (const n of myNotes) {
			for (const t of n.tags) tags.add(t.toLowerCase());
		}
		for (const row of reactedNotes) {
			for (const t of row.tags) tags.add(t.toLowerCase());
		}
		return tags;
	}
}
