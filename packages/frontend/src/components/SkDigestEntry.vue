<!--
SPDX-FileCopyrightText: Sharkey contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div ref="rootEl" :class="[$style.entry, { [$style.noGap]: noGap }]">
	<div @click.capture="onNoteClick($event, entry.note.id)">
		<DynamicNote
			:class="$style.note"
			:note="entry.note"
			:withHardMute="true"
			:data-scroll-anchor="entry.id"
			@reaction="markNoteRead(entry.note.id)"
		/>
	</div>
	<template v-if="entry.moreNotes.length > 0">
		<div v-if="expanded" :class="$style.moreList">
			<div v-for="moreNote in visibleMoreNotes" :key="moreNote.id" :class="$style.moreNote" @click.capture="onNoteClick($event, moreNote.id)">
				<DynamicNote
					:class="$style.note"
					:note="moreNote"
					:withHardMute="true"
					@reaction="markNoteRead(moreNote.id)"
				/>
			</div>
		</div>
		<button
			v-if="!expanded"
			type="button"
			class="_button"
			:class="$style.toggle"
			:aria-expanded="false"
			@click="showMore"
		>
			<i class="ti ti-chevron-down" aria-hidden="true"></i>
			<span>{{ i18n.tsx._dispatch.moreFromUser({ count: entry.moreNotes.length }) }}</span>
		</button>
		<div v-else :class="[$style.bar, $style.barSticky]">
			<button
				v-if="remainingMoreCount > 0"
				type="button"
				class="_button"
				:class="[$style.barButton, $style.barExpand]"
				@click="showMore"
			>
				<i class="ti ti-chevron-down" aria-hidden="true"></i>
				<span>{{ i18n.tsx._dispatch.showMoreBatch({ count: nextBatchCount, remaining: remainingMoreCount }) }}</span>
			</button>
			<button
				type="button"
				class="_button"
				:class="[$style.barButton, remainingMoreCount > 0 ? $style.barCollapseCompact : $style.barExpand]"
				:aria-expanded="true"
				@click="collapse"
			>
				<i class="ti ti-chevron-up" aria-hidden="true"></i>
				<span>{{ i18n.ts._dispatch.hideMore }}</span>
			</button>
		</div>
	</template>
</div>
</template>

<script lang="ts" setup>
import { computed, ref, useTemplateRef } from 'vue';
import type { DigestEntry } from '@/utility/digest-timeline.js';
import DynamicNote from '@/components/DynamicNote.vue';
import { i18n } from '@/i18n.js';

const EXPAND_BATCH_SIZE = 10;

const props = defineProps<{
	entry: DigestEntry;
	noGap?: boolean;
}>();

const emit = defineEmits<{
	(ev: 'read', noteIds: string[]): void;
}>();

const rootEl = useTemplateRef<HTMLElement>('rootEl');
const visibleMoreCount = ref(0);

const expanded = computed(() => visibleMoreCount.value > 0);
const visibleMoreNotes = computed(() => props.entry.moreNotes.slice(0, visibleMoreCount.value));
const remainingMoreCount = computed(() => Math.max(0, props.entry.moreNotes.length - visibleMoreCount.value));
const nextBatchCount = computed(() => Math.min(EXPAND_BATCH_SIZE, remainingMoreCount.value));

function markNoteRead(noteId: string) {
	emit('read', [noteId]);
}

function onNoteClick(ev: MouseEvent, noteId: string) {
	const target = ev.target;
	if (!(target instanceof Element)) return;
	const link = target.closest('a[href]');
	if (link?.getAttribute('href')?.startsWith('/notes/')) {
		markNoteRead(noteId);
	}
}

function showMore() {
	visibleMoreCount.value = Math.min(props.entry.moreNotes.length, visibleMoreCount.value + EXPAND_BATCH_SIZE);
}

function collapse() {
	visibleMoreCount.value = 0;
	const rect = rootEl.value?.getBoundingClientRect();
	if (rect && rect.top < 0) {
		rootEl.value?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
	}
}
</script>

<style lang="scss" module>
.entry {
	background: var(--MI_THEME-panel);
	border-radius: var(--MI-radius);
	overflow: clip;
	scroll-margin-top: calc(var(--MI-stickyTop, 0px) + 12px);

	&.noGap {
		border-radius: 0;
		border-bottom: solid 0.5px var(--MI_THEME-divider);
	}
}

.note {
	background: transparent;
}

.moreList {
	border-top: solid 0.5px var(--MI_THEME-divider);
	background: var(--MI_THEME-X2);
}

.moreNote {
	& + .moreNote {
		border-top: solid 0.5px var(--MI_THEME-divider);
	}
}

.toggle {
	display: flex;
	align-items: center;
	gap: 6px;
	width: 100%;
	box-sizing: border-box;
	padding: 10px 32px;
	border-top: solid 0.5px var(--MI_THEME-divider);
	color: var(--MI_THEME-fgTransparentWeak);
	font-size: 0.9em;
	text-align: left;
	transition: background 0.15s ease, color 0.15s ease;

	&:hover {
		background: var(--MI_THEME-X2);
		color: var(--MI_THEME-fg);
	}
}

.bar {
	display: flex;
	align-items: stretch;
	border-top: solid 0.5px var(--MI_THEME-divider);
	background: var(--MI_THEME-panel);
	font-size: 0.9em;
}

.barSticky {
	position: sticky;
	bottom: 0;
	z-index: 2;
}

.barButton {
	display: flex;
	align-items: center;
	gap: 6px;
	box-sizing: border-box;
	padding: 10px 32px;
	color: var(--MI_THEME-fgTransparentWeak);
	text-align: left;
	transition: background 0.15s ease, color 0.15s ease;

	&:hover {
		background: var(--MI_THEME-X2);
		color: var(--MI_THEME-fg);
	}
}

.barExpand {
	flex: 1 1 auto;
	min-width: 0;
}

.barCollapseCompact {
	flex: 0 0 auto;
	border-left: solid 0.5px var(--MI_THEME-divider);
	padding-left: 16px;
	padding-right: 24px;
}

@container (max-width: 580px) {
	.toggle,
	.barButton {
		padding: 10px 26px;
	}

	.barCollapseCompact {
		padding-left: 14px;
		padding-right: 20px;
	}
}

@container (max-width: 500px) {
	.toggle,
	.barButton {
		padding: 9px 22px;
	}

	.barCollapseCompact {
		padding-left: 12px;
		padding-right: 16px;
	}
}

@container (max-width: 480px) {
	.toggle,
	.barButton {
		padding: 8px 16px;
	}

	.barCollapseCompact {
		padding-left: 12px;
		padding-right: 14px;
	}
}
</style>
