/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { computed, onUnmounted, watch } from 'vue';
import * as Misskey from 'misskey-js';
import type { Ref } from 'vue';
import type { ComponentExposed } from 'vue-component-type-helpers';
import type MkPagination from '@/components/MkPagination.vue';
import { groupRenotes } from '@/utility/group-renotes.js';
import { prefer } from '@/preferences.js';
import { useStream } from '@/stream.js';
import { $i } from '@/i.js';

const MAX_SUBSCRIPTIONS = 256;

export function useGroupedNotes(paging: Readonly<Ref<ComponentExposed<typeof MkPagination> | null>>) {
	const notes = computed(() => Array.from(paging.value?.items.values() ?? []) as Misskey.entities.Note[]);
	const groupedNotes = computed(() => groupRenotes(notes.value, prefer.s.groupRenotes));
	const stream = $i ? useStream() : null;
	let subscribed = new Set<string>();

	// Hidden renotes still need deletion events, so undoing a renote removes its
	// author from the group and deleting the representative reveals the next one.
	watch(() => {
		const ids = new Set<string>();
		if (!prefer.s.groupRenotes) return ids;

		for (const note of notes.value) {
			ids.add(note.id);
			if (ids.size === MAX_SUBSCRIPTIONS) return ids;
			if (Misskey.note.isPureRenote(note)) ids.add(note.renote.id);
			if (ids.size === MAX_SUBSCRIPTIONS) return ids;
		}

		for (const item of paging.value?.queue.values() ?? []) {
			const note = item as Misskey.entities.Note;
			if (!Misskey.note.isPureRenote(note)) continue;
			ids.add(note.id);
			if (ids.size === MAX_SUBSCRIPTIONS) break;
			ids.add(note.renote.id);
			if (ids.size === MAX_SUBSCRIPTIONS) break;
		}

		return ids;
	}, next => {
		for (const id of subscribed) if (!next.has(id)) stream?.send('un', { id });
		for (const id of next) if (!subscribed.has(id)) stream?.send('s', { id });
		subscribed = next;
	}, { immediate: true, flush: 'post' });

	function onNoteUpdated(event: Misskey.NoteUpdatedEvent) {
		if (!prefer.s.groupRenotes || event.type !== 'deleted') return;
		for (const items of [paging.value?.items, paging.value?.queue]) {
			if (!items) continue;
			for (const [id, item] of items) {
				const note = item as Misskey.entities.Note;
				if (note.id === event.id || (Misskey.note.isPureRenote(note) && note.renote.id === event.id)) {
					items.delete(id);
				}
			}
		}
	}

	function onConnected() {
		for (const id of subscribed) stream?.send('s', { id });
	}

	stream?.on('noteUpdated', onNoteUpdated);
	stream?.on('_connected_', onConnected);
	onUnmounted(() => {
		stream?.off('noteUpdated', onNoteUpdated);
		stream?.off('_connected_', onConnected);
		for (const id of subscribed) stream?.send('un', { id });
	});

	return groupedNotes;
}
