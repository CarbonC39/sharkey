/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import type { StrollCandidateInput } from '@/core/stroll-ranking.js';
import {
	computeEngagementScore,
	extractValidDigestSeenIds,
	matchesTargetLang,
	normalizeProfileLang,
	paginateStrollResults,
	rankStrollCandidates,
} from '@/core/stroll-ranking.js';

const NOW = Date.parse('2026-12-22T12:00:00Z');
const HOUR = 3600_000;

function makeCandidate(
	id: string,
	userId: string,
	hoursAgo: number,
	overrides: Partial<StrollCandidateInput> = {},
): StrollCandidateInput {
	return {
		id,
		userId,
		createdAtMs: NOW - hoursAgo * HOUR,
		reactionsCount: 0,
		renoteCount: 0,
		repliesCount: 0,
		authorFollowersCount: 120,
		socialNoteHits: 0,
		socialAuthorFollowers: 0,
		tagMatches: 0,
		...overrides,
	};
}

describe('stroll-ranking language matching', () => {
	test('merges Simplified and Traditional Chinese under zh', () => {
		expect(normalizeProfileLang('zh-CN')).toBe('zh');
		expect(normalizeProfileLang('zh-TW')).toBe('zh');
		expect(normalizeProfileLang('zh-HK')).toBe('zh');
		expect(normalizeProfileLang('ja-JP')).toBe('ja');
		expect(normalizeProfileLang('en-US')).toBe('en');
		expect(normalizeProfileLang(null)).toBeNull();
	});

	test('matches Simplified and Traditional Chinese notes while excluding Japanese and English', () => {
		expect(matchesTargetLang('zh-CN', null, '今天去海边散步了，风很舒服。')).toBe(true);
		expect(matchesTargetLang('zh-CN', 'zh-TW', '今天的夕陽特別好看！')).toBe(true);
		expect(matchesTargetLang('zh-CN', 'zh-TW', '')).toBe(true); // pure image post from zh-TW author
		expect(matchesTargetLang('zh-CN', null, '今日は海辺をお散歩しました。')).toBe(false);
		expect(matchesTargetLang('zh-CN', null, 'Went for a quiet stroll by the beach today.')).toBe(false);
	});

	test('matches Japanese, Korean, and English based on profile lang and text script', () => {
		expect(matchesTargetLang('ja-JP', null, '猫とお散歩したよ')).toBe(true);
		expect(matchesTargetLang('ja-JP', null, '今天去散步了')).toBe(false);
		expect(matchesTargetLang('ko-KR', null, '오늘 산책했어요')).toBe(true);
		expect(matchesTargetLang('en-US', null, 'Nice afternoon coffee with friends')).toBe(true);
		expect(matchesTargetLang('en-US', null, '今天喝了一杯好喝的咖啡')).toBe(false);
		expect(matchesTargetLang(null, null, 'anything passes when unset')).toBe(true);
	});
});

describe('stroll-ranking scoring', () => {
	test('balanced mode peaks on moderate engagement and tapers mega-viral or huge broadcast accounts', () => {
		const quiet = computeEngagementScore({ reactionsCount: 0, renoteCount: 0, repliesCount: 0, authorFollowersCount: 100 }, 'balanced');
		const sweetSpot = computeEngagementScore({ reactionsCount: 6, renoteCount: 2, repliesCount: 2, authorFollowersCount: 150 }, 'balanced');
		const megaViral = computeEngagementScore({ reactionsCount: 300, renoteCount: 120, repliesCount: 40, authorFollowersCount: 20_000 }, 'balanced');

		expect(sweetSpot).toBeGreaterThan(quiet);
		expect(sweetSpot).toBeGreaterThan(megaViral);
	});

	test('popular mode increases monotonically with engagement', () => {
		const moderate = computeEngagementScore({ reactionsCount: 6, renoteCount: 2, repliesCount: 2, authorFollowersCount: 150 }, 'popular');
		const megaViral = computeEngagementScore({ reactionsCount: 300, renoteCount: 120, repliesCount: 40, authorFollowersCount: 20_000 }, 'popular');

		expect(megaViral).toBeGreaterThan(moderate);
	});

	test('elevates socially close notes and keeps at most one note per author', () => {
		const candidates: StrollCandidateInput[] = [
			makeCandidate('a1', 'alice', 4, { reactionsCount: 5, socialNoteHits: 2 }),
			makeCandidate('a2', 'alice', 2, { reactionsCount: 1 }),
			makeCandidate('b1', 'bob', 3, { reactionsCount: 5, socialNoteHits: 0 }),
			makeCandidate('c1', 'carol', 5, { reactionsCount: 4, socialAuthorFollowers: 3, tagMatches: 1 }),
		];

		const ranked = rankStrollCandidates(candidates, { nowMs: NOW, rankingMode: 'balanced' });
		expect(ranked.map(r => r.userId)).toEqual(['alice', 'carol', 'bob']);
		expect(ranked[0].id).toBe('a1');
	});
});

describe('stroll-ranking pagination', () => {
	test('does not skip or repeat notes when a first-page note is seen before the second page', () => {
		const ids = Array.from({ length: 36 }, (_, i) => String(i + 1));
		const candidates = ids.map((id, i) => makeCandidate(id, `author-${id}`, i));
		const options = { nowMs: NOW, rankingMode: 'balanced' } as const;
		const ranked = rankStrollCandidates(candidates, options);
		const firstPage = paginateStrollResults(ranked, { limit: 15, offset: 0, excludeIds: new Set() });
		expect(firstPage.map(note => note.id)).toEqual(ids.slice(0, 15));
		expect(paginateStrollResults(ranked, { limit: 20, offset: 15, excludeIds: new Set() }).map(note => note.id)).toEqual(ids.slice(15, 35));

		const seenIds = new Set(['1']);
		const reranked = rankStrollCandidates(candidates.filter(note => !seenIds.has(note.id)), options);
		const secondPage = paginateStrollResults(reranked, {
			limit: 20,
			offset: 15,
			excludeIds: new Set(firstPage.map(note => note.id)),
		});
		expect(secondPage.map(note => note.id)).toEqual(ids.slice(15, 35));
	});
});

describe('stroll-ranking seen notes', () => {
	test('extracts strings from recent UTC buckets and rejects invalid buckets', () => {
		const seenIds = extractValidDigestSeenIds([
			{ key: 'seen:2026-12-22', value: ['recent', 42, null] },
			{ key: 'seen:2026-12-09', value: ['older', 'recent'] },
			{ key: 'seen:2026-12-08', value: ['expired'] },
			{ key: 'seen:2026-12-25', value: ['future'] },
			{ key: 'seen:2026-12-22-extra', value: ['malformed'] },
			{ key: 'seen:2026-12-21', value: 'not an array' },
		], NOW);

		expect(seenIds).toEqual(new Set(['recent', 'older']));
	});

	test('caps each day at 2000 string IDs', () => {
		const ids = Array.from({ length: 2001 }, (_, i) => `note-${i}`);
		const seenIds = extractValidDigestSeenIds([
			{ key: 'seen:2026-12-22', value: [null, ...ids] },
			{ key: 'seen:2026-12-21', value: ['another-day'] },
		], NOW);

		expect(seenIds.size).toBe(2001);
		expect(seenIds.has('note-1999')).toBe(true);
		expect(seenIds.has('note-2000')).toBe(false);
		expect(seenIds.has('another-day')).toBe(true);
	});

	test('rejects impossible dates and processes at most 16 valid day buckets', () => {
		const validBuckets = Array.from({ length: 17 }, (_, i) => ({
			key: `seen:2026-12-${String(22 - i).padStart(2, '0')}`,
			value: [`note-${i}`],
		}));
		const seenIds = extractValidDigestSeenIds([
			{ key: 'seen:2026-11-31', value: ['invalid date'] },
			...validBuckets,
		], NOW, 30);

		expect(seenIds.size).toBe(16);
		expect(seenIds.has('invalid date')).toBe(false);
		expect(seenIds.has('note-15')).toBe(true);
		expect(seenIds.has('note-16')).toBe(false);
	});

	test.each(['balanced', 'popular'] as const)('deprioritizes exposed notes in %s mode', (rankingMode) => {
		const candidates = [makeCandidate('exposed', 'alice', 1), makeCandidate('fresh', 'bob', 2)];
		const options = { nowMs: NOW, rankingMode };
		const baseline = rankStrollCandidates(candidates, options);
		const ranked = rankStrollCandidates(candidates, { ...options, deprioritizeIds: new Set(['exposed']) });

		expect(baseline.map(note => note.id)).toEqual(['exposed', 'fresh']);
		expect(ranked.map(note => note.id)).toEqual(['fresh', 'exposed']);
		expect(ranked[1].score).toBe(baseline[0].score * 0.5);
		expect(ranked[0].score).toBe(baseline[1].score);
	});

	test('filtering seen notes before ranking lets another note from the same author surface', () => {
		const candidates = [makeCandidate('seen', 'alice', 1), makeCandidate('unread', 'alice', 2)];
		const options = { nowMs: NOW, rankingMode: 'balanced' } as const;
		const seenIds = extractValidDigestSeenIds([{ key: 'seen:2026-12-22', value: ['seen'] }], NOW);

		expect(rankStrollCandidates(candidates, options).map(note => note.id)).toEqual(['seen']);
		expect(rankStrollCandidates(candidates.filter(note => !seenIds.has(note.id)), options).map(note => note.id)).toEqual(['unread']);
	});
});
