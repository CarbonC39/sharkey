/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import {
	computeEngagementScore,
	matchesTargetLang,
	normalizeProfileLang,
	rankStrollCandidates,
} from '@/core/stroll-ranking.js';
import type { StrollCandidateInput } from '@/core/stroll-ranking.js';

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
