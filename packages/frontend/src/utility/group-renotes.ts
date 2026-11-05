/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as Misskey from 'misskey-js';

export type GroupedNote = {
	id: string;
	note: Misskey.entities.Note;
	renotes: Misskey.entities.Note[];
	shouldInsertAd: boolean;
};

type NoteWithAdMarker = Misskey.entities.Note & { _shouldInsertAd_?: boolean };

// Like Phanpy's boost deduplication, bound the number of distinct boosted
// targets remembered. Duplicate boosts do not renew a target's position.
export const RENOTE_GROUP_LIMIT = 100;

export function groupRenotes(notes: readonly Misskey.entities.Note[], enabled: boolean): GroupedNote[] {
	if (!enabled) {
		return notes.map(note => ({
			id: note.id,
			note,
			renotes: [],
			shouldInsertAd: (note as NoteWithAdMarker)._shouldInsertAd_ === true,
		}));
	}

	const groups: GroupedNote[] = [];
	const groupsByTarget = new Map<string, GroupedNote>();
	const recentBoosts = new Set<string>();
	const unboostedPositions = new Map<string, number>();
	let boostPosition = 0;
	for (const note of notes) {
		const isRenote = Misskey.note.isPureRenote(note);
		const id = isRenote ? note.renote.id : note.id;
		if (isRenote && !recentBoosts.has(id)) {
			boostPosition++;
			const originalPosition = unboostedPositions.get(id);
			if (originalPosition !== undefined && boostPosition - originalPosition > RENOTE_GROUP_LIMIT) {
				groupsByTarget.delete(id);
			}
			unboostedPositions.delete(id);
			recentBoosts.add(id);
			if (recentBoosts.size > RENOTE_GROUP_LIMIT) {
				const oldest = recentBoosts.values().next().value!;
				recentBoosts.delete(oldest);
				groupsByTarget.delete(oldest);
				unboostedPositions.delete(oldest);
			}
		}
		const shouldInsertAd = (note as NoteWithAdMarker)._shouldInsertAd_ === true;
		const group = groupsByTarget.get(id);

		if (group == null) {
			const entry = {
				id: note.id,
				note,
				renotes: isRenote ? [note] : [],
				shouldInsertAd,
			};
			groups.push(entry);
			groupsByTarget.set(id, entry);
			if (!isRenote) unboostedPositions.set(id, boostPosition);
			continue;
		}

		group.shouldInsertAd ||= shouldInsertAd;
		if (isRenote && !group.renotes.some(renote => renote.userId === note.userId)) {
			group.renotes.push(note);
		}
	}

	return groups;
}
