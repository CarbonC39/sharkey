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

export function groupRenotes(notes: readonly Misskey.entities.Note[], enabled: boolean): GroupedNote[] {
	if (!enabled) {
		return notes.map(note => ({
			id: note.id,
			note,
			renotes: [],
			shouldInsertAd: (note as NoteWithAdMarker)._shouldInsertAd_ === true,
		}));
	}

	const groups = new Map<string, GroupedNote>();
	for (const note of notes) {
		const isRenote = Misskey.note.isPureRenote(note);
		const id = isRenote ? note.renote.id : note.id;
		const shouldInsertAd = (note as NoteWithAdMarker)._shouldInsertAd_ === true;
		const group = groups.get(id);

		if (group == null) {
			groups.set(id, {
				id,
				note,
				renotes: isRenote ? [note] : [],
				shouldInsertAd,
			});
			continue;
		}

		group.shouldInsertAd ||= shouldInsertAd;
		if (isRenote && !group.renotes.some(renote => renote.userId === note.userId)) {
			group.renotes.push(note);
		}
	}

	return [...groups.values()];
}
