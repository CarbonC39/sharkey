<!--
SPDX-FileCopyrightText: Sharkey contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<component :is="prefer.s.enablePullToRefresh ? MkPullToRefresh : 'div'" :refresher="() => reloadTimeline()">
	<div :class="[$style.root, { [$style.noGap]: noGap }]">
		<MkLoading v-if="loading && allEntriesCount === 0"/>
		<template v-else-if="allEntriesCount === 0">
			<MkResult type="empty" :text="i18n.ts._dispatch.allRead">
				<MkButton v-if="!exhausted" :class="$style.more" :wait="loadingMore" primary rounded @click="loadNextWindow()">
					{{ i18n.ts.loadMore }}
				</MkButton>
			</MkResult>
		</template>
		<div v-else :class="{ '_gaps': !noGap }">
			<template v-for="win in visibleWindows" :key="win.index">
				<div v-if="win.index > 0" :class="$style.windowDivider">
					<span :class="$style.windowLabel">{{ formatWindowLabel(win) }}</span>
				</div>
				<div :class="{ '_gaps': !noGap }">
					<SkDigestEntry
						v-for="entry in win.entries"
						:key="`${win.index}:${entry.id}`"
						:entry="entry"
						:noGap="noGap"
						@read="onEntryRead"
					/>
				</div>
			</template>

			<div v-if="!exhausted || loadingMore" ref="sentinelEl" :class="$style.footer">
				<MkLoading v-if="loadingMore"/>
				<MkButton v-else :class="$style.more" :wait="loadingMore" primary rounded @click="loadNextWindow()">
					{{ i18n.ts.loadMore }}
				</MkButton>
			</div>
		</div>
	</div>
</component>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import * as Misskey from 'misskey-js';
import type { DigestWindow, DigestWindowHours } from '@/utility/digest-timeline.js';
import { buildDigestWindow, DEFAULT_DIGEST_WINDOW_HOURS, hasInteractedWithNote, isOriginalDigestNote } from '@/utility/digest-timeline.js';
import { getSharedDigestSeenStore } from '@/utility/digest-seen.js';
import MkPullToRefresh from '@/components/MkPullToRefresh.vue';
import MkButton from '@/components/MkButton.vue';
import SkDigestEntry from '@/components/SkDigestEntry.vue';
import { misskeyApi } from '@/utility/misskey-api.js';
import { useStream } from '@/stream.js';
import { $i } from '@/i.js';
import { prefer } from '@/preferences.js';
import { i18n } from '@/i18n.js';

const MAX_PAGES_PER_WINDOW = 5;
const PAGE_LIMIT = 100;
const MAX_LOOKBACK_DAYS = 14;
const AUTO_ADVANCE_EMPTY_WINDOWS = 2;

const props = withDefaults(defineProps<{
	withBots?: boolean;
	withSensitive?: boolean;
	onlyFiles?: boolean;
	windowHours?: DigestWindowHours;
	showSeen?: boolean;
}>(), {
	withBots: true,
	withSensitive: true,
	onlyFiles: false,
	windowHours: DEFAULT_DIGEST_WINDOW_HOURS,
	showSeen: false,
});

const noGap = !prefer.s.showGapBetweenNotesInTimeline;
const windows = ref<DigestWindow[]>([]);
const loading = ref(true);
const loadingMore = ref(false);
const exhausted = ref(false);
const sentinelEl = useTemplateRef<HTMLElement>('sentinelEl');

const visibleWindows = computed(() => windows.value.filter(w => w.entries.length > 0));
const allEntriesCount = computed(() => windows.value.reduce((sum, w) => sum + w.entries.length, 0));

const seenStore = $i ? getSharedDigestSeenStore($i.id) : null;
let sessionSeenSnapshot = new Set<string>();
let anchorNowMs = Date.now();
let nextWindowIndex = 0;
let cursorUntilId: string | undefined;
let rawBuffer: Misskey.entities.Note[] = [];
let rawExhausted = false;
let loadGeneration = 0;

let sentinelObserver: IntersectionObserver | null = null;

function onEntryRead(noteIds: string[]) {
	seenStore?.markSeen(noteIds);
}

function setupObservers() {
	if (typeof IntersectionObserver === 'undefined') return;

	sentinelObserver = new IntersectionObserver((records) => {
		if (records.some(r => r.isIntersecting) && !loading.value && !loadingMore.value && !exhausted.value) {
			void loadNextWindow();
		}
	}, { rootMargin: '320px 0px' });
}

watch(sentinelEl, (el, prev) => {
	if (prev) sentinelObserver?.unobserve(prev);
	if (el) sentinelObserver?.observe(el);
});

async function fetchUntilSince(sinceMs: number, gen: number): Promise<void> {
	let pages = 0;
	while (!rawExhausted && pages < MAX_PAGES_PER_WINDOW) {
		if (gen !== loadGeneration) return;

		const oldestBuffered = rawBuffer.length > 0 ? Date.parse(rawBuffer[rawBuffer.length - 1].createdAt) : Infinity;
		if (oldestBuffered < sinceMs) break;

		const batch = await misskeyApi('notes/timeline', {
			limit: PAGE_LIMIT,
			withRenotes: false,
			withBots: props.withBots,
			withFiles: props.onlyFiles || undefined,
			untilId: cursorUntilId,
		});

		if (gen !== loadGeneration) return;

		if (batch.length === 0) {
			rawExhausted = true;
			break;
		}

		rawBuffer.push(...batch);
		cursorUntilId = batch[batch.length - 1].id;
		pages++;

		if (batch.length < PAGE_LIMIT) {
			rawExhausted = true;
			break;
		}
	}
}

async function loadWindowAt(gen: number): Promise<DigestWindow | null> {
	const windowMs = props.windowHours * 3600_000;
	const maxLookbackMs = MAX_LOOKBACK_DAYS * 86_400_000;
	const index = nextWindowIndex;
	const untilMs = anchorNowMs - index * windowMs;
	const sinceMs = Math.max(anchorNowMs - maxLookbackMs, untilMs - windowMs);

	if (untilMs <= anchorNowMs - maxLookbackMs) {
		exhausted.value = true;
		return null;
	}

	await fetchUntilSince(sinceMs, gen);
	if (gen !== loadGeneration) return null;

	const win = buildDigestWindow(rawBuffer, {
		nowMs: anchorNowMs,
		sinceMs,
		untilMs,
		windowIndex: index,
		myUserId: $i?.id ?? null,
		seenIds: sessionSeenSnapshot,
		includeSeen: props.showSeen,
	});

	nextWindowIndex++;

	const reachedLimit = sinceMs <= anchorNowMs - maxLookbackMs;
	const hasOlderBuffered = rawBuffer.some(note => {
		if (!isOriginalDigestNote(note, $i?.id ?? null)) return false;
		if (!props.showSeen && (hasInteractedWithNote(note) || sessionSeenSnapshot.has(note.id))) return false;
		const createdMs = Date.parse(note.createdAt);
		return Number.isFinite(createdMs) && createdMs < sinceMs && createdMs >= anchorNowMs - maxLookbackMs;
	});
	if (reachedLimit || (rawExhausted && !hasOlderBuffered)) {
		exhausted.value = true;
	}

	windows.value = [...windows.value, win];
	return win;
}

async function loadNextWindow(): Promise<void> {
	if (loadingMore.value || exhausted.value) return;
	const gen = loadGeneration;
	loadingMore.value = true;
	try {
		let emptyCount = 0;
		while (!exhausted.value && emptyCount <= AUTO_ADVANCE_EMPTY_WINDOWS) {
			const win = await loadWindowAt(gen);
			if (gen !== loadGeneration) return;
			if (!win || win.entries.length > 0) break;
			emptyCount++;
		}
	} finally {
		if (gen === loadGeneration) {
			loadingMore.value = false;
		}
	}
}

async function reloadTimeline(): Promise<void> {
	const gen = ++loadGeneration;
	loading.value = true;
	loadingMore.value = false;
	exhausted.value = false;
	windows.value = [];
	rawBuffer = [];
	rawExhausted = false;
	cursorUntilId = undefined;
	nextWindowIndex = 0;
	anchorNowMs = Date.now();

	try {
		if (seenStore) {
			await seenStore.flush();
			await seenStore.syncFromRemote();
			if (gen !== loadGeneration) return;
			sessionSeenSnapshot = seenStore.getSnapshot();
		} else {
			sessionSeenSnapshot = new Set();
		}

		let emptyCount = 0;
		while (!exhausted.value && emptyCount <= AUTO_ADVANCE_EMPTY_WINDOWS) {
			const win = await loadWindowAt(gen);
			if (gen !== loadGeneration) return;
			if (!win || win.entries.length > 0) break;
			emptyCount++;
		}
	} finally {
		if (gen === loadGeneration) {
			loading.value = false;
		}
	}
}

async function markAllAsRead(): Promise<void> {
	if (seenStore) {
		const ids = windows.value.flatMap(w => w.entries.flatMap(e => e.allNoteIds));
		if (ids.length > 0) {
			seenStore.markSeen(ids);
			await seenStore.flush();
		}
	}
	await reloadTimeline();
}

async function clearSeen(): Promise<void> {
	if (seenStore) {
		await seenStore.clearAll();
	}
	await reloadTimeline();
}

function formatWindowLabel(win: DigestWindow): string {
	const locale = prefer.s.lang || undefined;
	const fmt = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
	return `${fmt.format(new Date(win.sinceMs))} – ${fmt.format(new Date(win.untilMs))}`;
}

function onVisibilityChange() {
	if (window.document.visibilityState === 'hidden') {
		void seenStore?.flush();
	}
}

const stream = $i ? useStream() : null;
const mainChannel = stream ? stream.useChannel('main') : null;

function onRegistryUpdated(payload: { scope?: string[]; key: string; value: unknown }) {
	if (!payload.scope) return;
	seenStore?.applyRegistryUpdate({
		scope: payload.scope,
		key: payload.key,
		value: payload.value,
	});
}

watch(
	() => [props.withBots, props.withSensitive, props.onlyFiles, props.windowHours, props.showSeen],
	() => {
		void reloadTimeline();
	},
);

onMounted(() => {
	setupObservers();
	if (sentinelEl.value) sentinelObserver?.observe(sentinelEl.value);
	mainChannel?.on('registryUpdated', onRegistryUpdated);
	window.document.addEventListener('visibilitychange', onVisibilityChange);
	void reloadTimeline();
});

onBeforeUnmount(() => {
	sentinelObserver?.disconnect();
	mainChannel?.off('registryUpdated', onRegistryUpdated);
	mainChannel?.dispose();
	window.document.removeEventListener('visibilitychange', onVisibilityChange);
	void seenStore?.flush();
});

defineExpose({
	reloadTimeline,
	markAllAsRead,
	clearSeen,
});
</script>

<style lang="scss" module>
.root {
	container-type: inline-size;

	&.noGap {
		background: var(--MI_THEME-panel);
	}

	&:not(.noGap) {
		background: var(--MI-universal-timeline-bg, var(--MI_THEME-bg));
	}
}

.windowDivider {
	display: flex;
	align-items: center;
	gap: 12px;
	padding: 8px 16px;
	color: var(--MI_THEME-fgTransparentWeak);
	font-size: 0.85em;

	&::before,
	&::after {
		content: '';
		flex: 1;
		height: 1px;
		background: var(--MI_THEME-divider);
	}
}

.windowLabel {
	white-space: nowrap;
}

.footer {
	padding: 16px 0;
}

.more {
	margin-left: auto;
	margin-right: auto;
}
</style>
