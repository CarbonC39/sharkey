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
	for (const note of notes) {
		const shouldInsertAd = (note as NoteWithAdMarker)._shouldInsertAd_ === true;
		if (!Misskey.note.isPureRenote(note)) {
			groups.push({
				id: note.id,
				note,
				renotes: [],
				shouldInsertAd,
			});
			continue;
		}

		const id = note.renote.id;
		if (!recentBoosts.has(id)) {
			recentBoosts.add(id);
			if (recentBoosts.size > RENOTE_GROUP_LIMIT) {
				const oldest = recentBoosts.values().next().value!;
				recentBoosts.delete(oldest);
				groupsByTarget.delete(oldest);
			}
		}

		const group = groupsByTarget.get(id);
		if (group == null) {
			const entry = {
				id: note.id,
				note,
				renotes: [note],
				shouldInsertAd,
			};
			groups.push(entry);
			groupsByTarget.set(id, entry);
			continue;
		}

		group.shouldInsertAd ||= shouldInsertAd;
		if (!group.renotes.some(renote => renote.userId === note.userId)) {
			group.renotes.push(note);
		}
	}

	return groups;
}
