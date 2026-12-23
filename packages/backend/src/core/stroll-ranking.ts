/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export type StrollRankingMode = 'balanced' | 'popular';
export type StrollScope = 'all' | 'remote' | 'local';

export type StrollCandidateInput = {
	id: string;
	userId: string;
	createdAtMs: number;
	reactionsCount: number;
	renoteCount: number;
	repliesCount: number;
	authorFollowersCount: number;
	socialNoteHits: number;
	socialAuthorFollowers: number;
	tagMatches: number;
};

export type ScoredStrollCandidate = {
	id: string;
	userId: string;
	score: number;
	createdAtMs: number;
};

export const STROLL_DEPRIORITIZE_MULTIPLIER = 0.5;

const DAY_MS = 86_400_000;
const MAX_SEEN_DAY_BUCKETS = 16;
const MAX_IDS_PER_DAY = 2000;
const SEEN_DAY_KEY = /^seen:(\d{4}-\d{2}-\d{2})$/;

export function extractValidDigestSeenIds(
	items: readonly { key: string; value: unknown }[],
	nowMs: number,
	retentionDays = 14,
): Set<string> {
	const seenIds = new Set<string>();
	const days = new Set<string>();
	for (const { key, value } of items) {
		const day = SEEN_DAY_KEY.exec(key)?.[1];
		if (day == null || days.has(day) || !Array.isArray(value)) continue;

		const midnight = Date.parse(`${day}T00:00:00Z`);
		if (!Number.isFinite(midnight) || midnight < nowMs - retentionDays * DAY_MS || midnight > nowMs + 2 * DAY_MS) continue;
		if (new Date(midnight).toISOString().slice(0, 10) !== day) continue;

		days.add(day);
		let count = 0;
		for (const id of value) {
			if (typeof id !== 'string') continue;
			seenIds.add(id);
			if (++count === MAX_IDS_PER_DAY) break;
		}
		if (days.size === MAX_SEEN_DAY_BUCKETS) break;
	}
	return seenIds;
}

const URL_RE = /https?:\/\/\S+/gi;
const MENTION_RE = /(?:^|[\s(])@[\w.-]+(?:@[\w.-]+)?/g;
const CUSTOM_EMOJI_RE = /:[a-zA-Z0-9_+-]+(?:@[a-zA-Z0-9.-]+)?:/g;

const KANA_RE = /[\u3040-\u309F\u30A0-\u30FF\uFF65-\uFF9F]/g;
const HANGUL_RE = /[\uAC00-\uD7AF\u1100-\u11FF]/g;
const HAN_RE = /[\u4E00-\u9FFF\u3400-\u4DBF]/g;
const CYRILLIC_RE = /[\u0400-\u04FF]/g;
const ARABIC_RE = /[\u0600-\u06FF]/g;
const LATIN_RE = /[A-Za-z\u00C0-\u024F]/g;

const LATIN_LANGS = new Set([
	'en', 'es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'sv', 'da', 'no', 'nb', 'nn',
	'fi', 'cs', 'sk', 'hu', 'ro', 'tr', 'vi', 'id', 'ms', 'ca', 'eu', 'gl', 'eo',
]);

const CYRILLIC_LANGS = new Set(['ru', 'uk', 'be', 'bg', 'sr', 'mk', 'kk']);
const ARABIC_LANGS = new Set(['ar', 'fa', 'ur']);

export function normalizeProfileLang(lang: string | null | undefined): string | null {
	if (lang == null) return null;
	const cleaned = lang.trim().toLowerCase();
	if (cleaned.length === 0) return null;
	if (cleaned === 'zh' || cleaned.startsWith('zh-') || cleaned.startsWith('zh_')) {
		return 'zh';
	}
	if (cleaned === 'ja' || cleaned.startsWith('ja-') || cleaned.startsWith('ja_')) {
		return 'ja';
	}
	if (cleaned === 'ko' || cleaned.startsWith('ko-') || cleaned.startsWith('ko_')) {
		return 'ko';
	}
	const base = cleaned.split(/[-_]/)[0];
	return base.length > 0 ? base : null;
}

function countMatches(text: string, re: RegExp): number {
	const m = text.match(re);
	return m ? m.length : 0;
}

export function matchesTargetLang(
	targetLang: string | null | undefined,
	authorLang: string | null | undefined,
	noteText: string | null | undefined,
): boolean {
	const target = normalizeProfileLang(targetLang);
	if (target == null) return true;

	const author = normalizeProfileLang(authorLang);
	const stripped = (noteText ?? '')
		.replace(URL_RE, ' ')
		.replace(MENTION_RE, ' ')
		.replace(CUSTOM_EMOJI_RE, ' ')
		.trim();

	const kana = countMatches(stripped, KANA_RE);
	const hangul = countMatches(stripped, HANGUL_RE);
	const han = countMatches(stripped, HAN_RE);
	const cyrillic = countMatches(stripped, CYRILLIC_RE);
	const arabic = countMatches(stripped, ARABIC_RE);
	const latin = countMatches(stripped, LATIN_RE);
	const totalLetters = kana + hangul + han + cyrillic + arabic + latin;

	if (target === 'zh') {
		if (kana >= 2) return false;
		if (han >= 2) return true;
		if (totalLetters >= 6 && han === 0) return false;
		if (author != null) return author === 'zh';
		return han > 0;
	}

	if (target === 'ja') {
		if (kana >= 1) return true;
		if (hangul >= 2) return false;
		if (author === 'ja') return true;
		if (author != null && author !== 'ja') return false;
		return false;
	}

	if (target === 'ko') {
		if (hangul >= 2) return true;
		if (totalLetters >= 6 && hangul === 0) return false;
		return author === 'ko';
	}

	if (CYRILLIC_LANGS.has(target)) {
		if (cyrillic >= 3) return author == null || author === target;
		if (totalLetters >= 6 && cyrillic === 0) return false;
		return author === target;
	}

	if (ARABIC_LANGS.has(target)) {
		if (arabic >= 3) return author == null || author === target;
		if (totalLetters >= 6 && arabic === 0) return false;
		return author === target;
	}

	if (LATIN_LANGS.has(target)) {
		if (author === target) return true;
		if (author != null && author !== target) return false;
		if (totalLetters === 0) return false;
		return latin / totalLetters >= 0.6;
	}

	return author === target;
}

export function computeEngagementScore(
	input: Pick<StrollCandidateInput, 'reactionsCount' | 'renoteCount' | 'repliesCount' | 'authorFollowersCount'>,
	rankingMode: StrollRankingMode,
): number {
	const raw = input.reactionsCount + input.renoteCount * 1.5 + input.repliesCount * 1.8;

	if (rankingMode === 'popular') {
		return 0.35 + Math.log1p(raw) * 0.65;
	}

	// Balanced mode: smooth inverted-U sweet spot favoring approachable conversations (2..18)
	// while gently tapering mega-viral posts and very large broadcast accounts.
	let base: number;
	if (raw <= 0) {
		base = 0.35;
	} else if (raw <= 18) {
		base = 0.45 + Math.log1p(raw) * 0.36;
	} else {
		const peak = 0.45 + Math.log1p(18) * 0.36;
		const excess = raw - 18;
		base = Math.max(0.65, peak / (1 + excess / 70));
	}

	if (input.repliesCount >= 1) {
		base += Math.min(0.2, input.repliesCount * 0.08);
	}

	if (input.authorFollowersCount > 2000) {
		const reachDamp = 1 / (1 + Math.log10(input.authorFollowersCount / 2000) * 0.35);
		base *= reachDamp;
	}

	return base;
}

export function scoreStrollCandidate(
	input: StrollCandidateInput,
	nowMs: number,
	rankingMode: StrollRankingMode,
): number {
	const ageHours = Math.max(0, (nowMs - input.createdAtMs) / 3600_000);
	const recency = 1 / Math.pow(1 + ageHours / 18, 1.35);
	const engagement = computeEngagementScore(input, rankingMode);
	const relevance = 1
		+ Math.min(2.5, input.socialNoteHits * 0.85)
		+ Math.min(1.8, Math.log1p(input.socialAuthorFollowers) * 0.65)
		+ Math.min(1.2, input.tagMatches * 0.45);

	return relevance * engagement * recency;
}

export function rankStrollCandidates(
	candidates: readonly StrollCandidateInput[],
	options: {
		nowMs: number;
		rankingMode: StrollRankingMode;
		deprioritizeIds?: ReadonlySet<string>;
	},
): ScoredStrollCandidate[] {
	const scored: ScoredStrollCandidate[] = candidates.map(c => ({
		id: c.id,
		userId: c.userId,
		score: scoreStrollCandidate(c, options.nowMs, options.rankingMode)
			* (options.deprioritizeIds?.has(c.id) ? STROLL_DEPRIORITIZE_MULTIPLIER : 1),
		createdAtMs: c.createdAtMs,
	}));

	scored.sort((a, b) => (
		(b.score - a.score) ||
		(b.createdAtMs - a.createdAtMs) ||
		(b.id > a.id ? 1 : -1)
	));

	// Keep at most 1 note per author (highest-scoring note wins)
	const seenAuthors = new Set<string>();
	const deduped: ScoredStrollCandidate[] = [];
	for (const item of scored) {
		if (seenAuthors.has(item.userId)) continue;
		seenAuthors.add(item.userId);
		deduped.push(item);
	}

	return deduped;
}

export function paginateStrollResults(
	ranked: readonly ScoredStrollCandidate[],
	{ limit, offset, excludeIds }: { limit: number; offset: number; excludeIds: ReadonlySet<string> },
): ScoredStrollCandidate[] {
	if (excludeIds.size > 0) {
		return ranked.filter(item => !excludeIds.has(item.id)).slice(0, limit);
	}
	return ranked.slice(offset, offset + limit);
}
