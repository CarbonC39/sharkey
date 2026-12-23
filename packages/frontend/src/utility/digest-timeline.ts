/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';

export const DIGEST_WINDOW_OPTIONS = [12, 24, 48] as const;
export type DigestWindowHours = typeof DIGEST_WINDOW_OPTIONS[number];

export const DEFAULT_DIGEST_WINDOW_HOURS: DigestWindowHours = 24;
export const DEFAULT_FRESH_HOURS = 4;
export const MAX_ENGAGEMENT_BOOST_HOURS = 4;

export type DigestEntry = {
	id: string;
	userId: string;
	note: Misskey.entities.Note;
	moreNotes: Misskey.entities.Note[];
	allNoteIds: string[];
	sortTime: number;
	windowIndex: number;
};

export type DigestWindow = {
	index: number;
	sinceMs: number;
	untilMs: number;
	entries: DigestEntry[];
};

export type DigestRawTimeline = {
	notes: Misskey.entities.Note[];
	notesById: Map<string, Misskey.entities.Note>;
	cursorUntilId?: string;
	rawExhausted: boolean;
};

export function createDigestRawTimeline(): DigestRawTimeline {
	return { notes: [], notesById: new Map(), rawExhausted: false };
}

export function mergeFetchedRawNotes(timeline: DigestRawTimeline, batch: readonly Misskey.entities.Note[]): void {
	const lastId = batch.at(-1)?.id;
	for (const note of batch) {
		if (timeline.notesById.has(note.id)) continue;
		timeline.notesById.set(note.id, note);
		timeline.notes.push(note);
	}
	timeline.rawExhausted = lastId === undefined || lastId === timeline.cursorUntilId;
	timeline.cursorUntilId = lastId ?? timeline.cursorUntilId;
}

export function hasCompletedDigestWindow(timeline: DigestRawTimeline, sinceMs: number): boolean {
	const oldest = timeline.notes.at(-1);
	return timeline.rawExhausted || (oldest !== undefined && Date.parse(oldest.createdAt) < sinceMs);
}

export function updateDigestWindows(windows: readonly DigestWindow[], win: DigestWindow, completed: boolean) {
	const updated = [...windows];
	const position = updated.findIndex(existing => existing.index === win.index);
	if (position === -1) {
		updated.push(win);
	} else {
		updated[position] = win;
	}
	return {
		windows: updated,
		nextWindowIndex: completed ? win.index + 1 : win.index,
	};
}

export type BuildDigestWindowOptions = {
	nowMs: number;
	sinceMs: number;
	untilMs: number;
	windowIndex: number;
	myUserId?: string | null;
	seenIds?: ReadonlySet<string>;
	includeSeen?: boolean;
	freshHours?: number;
};

export function isOriginalDigestNote(note: Misskey.entities.Note, myUserId?: string | null): boolean {
	if (Misskey.note.isPureRenote(note)) return false;
	if (myUserId != null && note.userId === myUserId) return false;
	if (note.replyId != null) {
		// Keep self-replies (threads by the same author); exclude replies to others.
		if (note.reply == null || note.reply.userId !== note.userId) return false;
	}
	return true;
}

export function hasInteractedWithNote(note: Misskey.entities.Note): boolean {
	return note.myReaction != null || note.isFavorited === true || note.isRenoted === true;
}

export function getNoteEngagement(note: Partial<Pick<Misskey.entities.Note, 'reactions' | 'renoteCount' | 'repliesCount'>>): number {
	const reactions = Object.values(note.reactions ?? {}).reduce((sum, count) => sum + (Number.isFinite(count) ? count : 0), 0);
	return reactions + (note.renoteCount ?? 0) * 1.5 + (note.repliesCount ?? 0) * 1.2;
}

function noteCreatedMs(note: Misskey.entities.Note): number {
	const parsed = Date.parse(note.createdAt);
	return Number.isFinite(parsed) ? parsed : 0;
}

type CollapsedCandidate = {
	note: Misskey.entities.Note;
	createdMs: number;
	engagement: number;
	memberIds: string[];
	interacted: boolean;
};

function collapseSelfReplyThreads(notes: Misskey.entities.Note[]): CollapsedCandidate[] {
	const byId = new Map<string, Misskey.entities.Note>();
	for (const note of notes) {
		byId.set(note.id, note);
	}

	const rootIdCache = new Map<string, string>();

	function findRootId(note: Misskey.entities.Note): string {
		const cached = rootIdCache.get(note.id);
		if (cached != null) return cached;

		const visited = new Set<string>([note.id]);
		let current = note;
		while (current.replyId != null) {
			const parent = byId.get(current.replyId);
			if (parent == null || parent.userId !== note.userId || visited.has(parent.id)) {
				break;
			}
			visited.add(parent.id);
			current = parent;
		}
		rootIdCache.set(note.id, current.id);
		return current.id;
	}

	const threads = new Map<string, CollapsedCandidate>();
	for (const note of notes) {
		const rootId = findRootId(note);
		const rootNote = byId.get(rootId) ?? note;
		const engagement = getNoteEngagement(note);
		const interacted = hasInteractedWithNote(note);
		const existing = threads.get(rootId);
		if (existing == null) {
			threads.set(rootId, {
				note: rootNote,
				createdMs: noteCreatedMs(rootNote),
				engagement: Math.max(getNoteEngagement(rootNote), engagement),
				memberIds: [note.id],
				interacted: hasInteractedWithNote(rootNote) || interacted,
			});
		} else {
			existing.engagement = Math.max(existing.engagement, engagement);
			existing.interacted ||= interacted;
			if (!existing.memberIds.includes(note.id)) {
				existing.memberIds.push(note.id);
			}
		}
	}

	// Ensure root note id is always included first in memberIds.
	for (const candidate of threads.values()) {
		if (!candidate.memberIds.includes(candidate.note.id)) {
			candidate.memberIds.unshift(candidate.note.id);
		}
	}

	return Array.from(threads.values());
}

function pickRepresentative(candidates: CollapsedCandidate[], freshCutoffMs: number): CollapsedCandidate {
	const fresh = candidates.filter(c => c.createdMs >= freshCutoffMs);
	if (fresh.length > 0) {
		return fresh.reduce((best, item) => (
			item.createdMs > best.createdMs || (item.createdMs === best.createdMs && item.note.id > best.note.id)
				? item
				: best
		));
	}

	return candidates.reduce((best, item) => {
		if (item.engagement !== best.engagement) {
			return item.engagement > best.engagement ? item : best;
		}
		const itemHasMedia = (item.note.files?.length ?? item.note.fileIds?.length ?? 0) > 0;
		const bestHasMedia = (best.note.files?.length ?? best.note.fileIds?.length ?? 0) > 0;
		if (itemHasMedia !== bestHasMedia) {
			return itemHasMedia ? item : best;
		}
		if (item.createdMs !== best.createdMs) {
			return item.createdMs > best.createdMs ? item : best;
		}
		return item.note.id > best.note.id ? item : best;
	});
}

function isPartOfOtherReplyThread(
	note: Misskey.entities.Note,
	rawById: ReadonlyMap<string, Misskey.entities.Note>,
): boolean {
	const visited = new Set<string>([note.id]);
	let current: Misskey.entities.Note = note;
	while (current.replyId != null) {
		const inlineParent = current.reply;
		if (inlineParent != null && inlineParent.userId !== note.userId) {
			return true;
		}
		const bufferedParent = rawById.get(current.replyId);
		if (bufferedParent != null) {
			if (bufferedParent.userId !== note.userId) return true;
			if (visited.has(bufferedParent.id)) return false;
			visited.add(bufferedParent.id);
			current = bufferedParent;
			continue;
		}
		if (inlineParent == null) {
			return true;
		}
		if (inlineParent.reply != null && inlineParent.reply.userId !== note.userId) {
			return true;
		}
		return false;
	}
	return false;
}

export function buildDigestWindow(
	rawNotes: readonly Misskey.entities.Note[],
	options: BuildDigestWindowOptions,
): DigestWindow {
	const {
		nowMs,
		sinceMs,
		untilMs,
		windowIndex,
		myUserId = null,
		seenIds,
		includeSeen = false,
		freshHours = DEFAULT_FRESH_HOURS,
	} = options;

	const rawById = new Map<string, Misskey.entities.Note>();
	for (const note of rawNotes) {
		if (!rawById.has(note.id)) {
			rawById.set(note.id, note);
		}
	}

	const inWindow: Misskey.entities.Note[] = [];
	for (const note of rawById.values()) {
		if (!isOriginalDigestNote(note, myUserId)) continue;
		if (isPartOfOtherReplyThread(note, rawById)) continue;
		const createdMs = noteCreatedMs(note);
		const withinUpper = windowIndex === 0 ? createdMs <= untilMs : createdMs < untilMs;
		if (createdMs < sinceMs || !withinUpper) continue;
		inWindow.push(note);
	}

	const collapsed = collapseSelfReplyThreads(inWindow);
	const byUser = new Map<string, CollapsedCandidate[]>();
	for (const candidate of collapsed) {
		if (!includeSeen) {
			if (candidate.interacted) continue;
			if (seenIds != null && candidate.memberIds.some(id => seenIds.has(id))) continue;
		}
		const list = byUser.get(candidate.note.userId);
		if (list) {
			list.push(candidate);
		} else {
			byUser.set(candidate.note.userId, [candidate]);
		}
	}

	const freshCutoffMs = nowMs - freshHours * 3600_000;
	const entries: DigestEntry[] = [];

	for (const [userId, candidates] of byUser.entries()) {
		const representative = pickRepresentative(candidates, freshCutoffMs);
		const moreCandidates = candidates
			.filter(c => c.note.id !== representative.note.id)
			.sort((a, b) => (b.createdMs - a.createdMs) || (b.note.id > a.note.id ? 1 : -1));

		const allIdSet = new Set<string>();
		for (const candidate of candidates) {
			for (const id of candidate.memberIds) {
				allIdSet.add(id);
			}
		}

		let sortTime: number;
		if (representative.createdMs >= freshCutoffMs) {
			sortTime = representative.createdMs;
		} else {
			const boostHours = Math.min(MAX_ENGAGEMENT_BOOST_HOURS, Math.log1p(representative.engagement));
			sortTime = Math.min(freshCutoffMs - 1, representative.createdMs + boostHours * 3600_000);
		}

		entries.push({
			id: representative.note.id,
			userId,
			note: representative.note,
			moreNotes: moreCandidates.map(c => c.note),
			allNoteIds: Array.from(allIdSet),
			sortTime,
			windowIndex,
		});
	}

	entries.sort((a, b) => (
		(b.sortTime - a.sortTime) ||
		(noteCreatedMs(b.note) - noteCreatedMs(a.note)) ||
		(b.id > a.id ? 1 : -1)
	));

	return {
		index: windowIndex,
		sinceMs,
		untilMs,
		entries,
	};
}
