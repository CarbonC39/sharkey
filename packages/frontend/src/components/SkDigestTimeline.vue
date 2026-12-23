<!--
SPDX-FileCopyrightText: Sharkey contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<component :is="prefer.s.enablePullToRefresh ? MkPullToRefresh : 'div'" :refresher="() => reloadTimeline()">
	<div :class="[$style.root, { [$style.noGap]: noGap }]">
		<MkLoading v-if="loading && allEntriesCount === 0"/>
		<MkError v-else-if="loadError && allEntriesCount === 0" @retry="reloadTimeline()"/>
		<template v-else-if="allEntriesCount === 0">
			<MkLoading v-if="loadingMore"/>
			<MkError v-else-if="loadMoreError" @retry="loadNextWindow()"/>
			<MkResult v-else type="empty" :text="i18n.ts._dispatch.allRead">
				<MkButton v-if="!exhausted" :class="$style.more" primary rounded @click="loadNextWindow()">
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

			<div v-if="!exhausted || loadingMore || loadMoreError" ref="sentinelEl" :class="$style.footer">
				<MkLoading v-if="loadingMore"/>
				<MkError v-else-if="loadMoreError" @retry="loadNextWindow()"/>
				<MkButton v-else :class="$style.more" primary rounded @click="loadNextWindow()">
					{{ i18n.ts.loadMore }}
				</MkButton>
			</div>
		</div>
	</div>
</component>
</template>

<script lang="ts" setup>
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import type { DigestWindow, DigestWindowHours } from '@/utility/digest-timeline.js';
import {
	buildDigestWindow,
	createDigestRawTimeline,
	DEFAULT_DIGEST_WINDOW_HOURS,
	hasCompletedDigestWindow,
	hasInteractedWithNote,
	isOriginalDigestNote,
	mergeFetchedRawNotes,
	updateDigestWindows,
} from '@/utility/digest-timeline.js';
import { getSharedDigestSeenStore } from '@/utility/digest-seen.js';
import MkPullToRefresh from '@/components/MkPullToRefresh.vue';
import MkButton from '@/components/MkButton.vue';
import SkDigestEntry from '@/components/SkDigestEntry.vue';
import { misskeyApi } from '@/utility/misskey-api.js';
import { useStream } from '@/stream.js';
import { $i } from '@/i.js';
import { prefer } from '@/preferences.js';
import { i18n } from '@/i18n.js';

const MAX_PAGES_PER_STEP = 3;
const PAGE_LIMIT = 50;
const MAX_LOOKBACK_MS = 14 * 86_400_000;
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
const loadError = ref(false);
const loadMoreError = ref(false);
const exhausted = ref(false);
const sentinelEl = useTemplateRef<HTMLElement>('sentinelEl');

const visibleWindows = computed(() => windows.value.filter(w => w.entries.length > 0));
const allEntriesCount = computed(() => windows.value.reduce((sum, w) => sum + w.entries.length, 0));

const seenStore = $i ? getSharedDigestSeenStore($i.id) : null;
let initialSessionSeen = new Set<string>();
const sessionReadIds = new Set<string>();
let advanceAfterRemoteSync = false;
let anchorNowMs = Date.now();
let nextWindowIndex = 0;
let rawTimeline = createDigestRawTimeline();
let loadGeneration = 0;

let sentinelObserver: IntersectionObserver | null = null;

function onEntryRead(noteIds: string[]) {
	for (const id of noteIds) sessionReadIds.add(id);
	seenStore?.markSeen(noteIds);
}

function setupObservers() {
	if (typeof IntersectionObserver === 'undefined') return;

	sentinelObserver = new IntersectionObserver((records) => {
		if (records.some(r => r.isIntersecting) && !loading.value && !loadingMore.value && !exhausted.value && !loadError.value && !loadMoreError.value) {
			void loadNextWindow();
		}
	}, { rootMargin: '320px 0px' });
}

watch(sentinelEl, (el, prev) => {
	if (prev) sentinelObserver?.unobserve(prev);
	if (el) sentinelObserver?.observe(el);
});

async function fetchUntilSince(sinceMs: number, gen: number, pageBudget: number): Promise<number> {
	let pagesRemaining = pageBudget;
	while (pagesRemaining > 0 && !hasCompletedDigestWindow(rawTimeline, sinceMs)) {
		pagesRemaining--;
		const batch = await misskeyApi('notes/timeline', {
			limit: PAGE_LIMIT,
			allowPartial: true,
			withRenotes: false,
			withBots: props.withBots,
			withFiles: props.onlyFiles || undefined,
			untilId: rawTimeline.cursorUntilId,
		});

		if (gen !== loadGeneration) break;
		mergeFetchedRawNotes(rawTimeline, batch);
	}
	return pagesRemaining;
}

function rebuildWindow(index: number, sinceMs: number, untilMs: number): DigestWindow {
	return buildDigestWindow(rawTimeline.notes, {
		nowMs: anchorNowMs,
		sinceMs,
		untilMs,
		windowIndex: index,
		myUserId: $i?.id ?? null,
		seenIds: initialSessionSeen,
		includeSeen: props.showSeen,
	});
}

function advanceIfRemoteSyncEmptiedWindows() {
	if (!advanceAfterRemoteSync || loading.value || loadingMore.value) return;
	advanceAfterRemoteSync = false;
	if (allEntriesCount.value === 0 && !exhausted.value && !loadError.value && !loadMoreError.value) {
		void loadNextWindow();
	}
}

function applyRemoteSeen(gen: number, ids: Set<string>) {
	if (gen !== loadGeneration) return;
	let changed = false;
	for (const id of ids) {
		if (initialSessionSeen.has(id) || sessionReadIds.has(id)) continue;
		initialSessionSeen.add(id);
		changed = true;
	}
	if (!changed || props.showSeen) return;

	const hadEntries = allEntriesCount.value > 0;
	windows.value = windows.value.map(win => rebuildWindow(win.index, win.sinceMs, win.untilMs));
	if (hadEntries && allEntriesCount.value === 0) {
		advanceAfterRemoteSync = true;
		advanceIfRemoteSyncEmptiedWindows();
	}
}

async function loadWindowStep(gen: number): Promise<void> {
	const windowMs = props.windowHours * 3600_000;
	const lookbackCutoffMs = anchorNowMs - MAX_LOOKBACK_MS;
	let pagesRemaining = MAX_PAGES_PER_STEP;

	for (let emptyCount = 0; !exhausted.value && pagesRemaining > 0 && emptyCount <= AUTO_ADVANCE_EMPTY_WINDOWS; emptyCount++) {
		const index = nextWindowIndex;
		const untilMs = anchorNowMs - index * windowMs;
		const sinceMs = Math.max(lookbackCutoffMs, untilMs - windowMs);

		pagesRemaining = await fetchUntilSince(sinceMs, gen, pagesRemaining);
		if (gen !== loadGeneration) return;

		const win = rebuildWindow(index, sinceMs, untilMs);
		const completed = hasCompletedDigestWindow(rawTimeline, sinceMs);
		const updated = updateDigestWindows(windows.value, win, completed);
		windows.value = updated.windows;
		nextWindowIndex = updated.nextWindowIndex;
		if (!completed) return;

		exhausted.value = sinceMs <= lookbackCutoffMs || (rawTimeline.rawExhausted && !rawTimeline.notes.some(note => {
			if (!isOriginalDigestNote(note, $i?.id ?? null)) return false;
			if (!props.showSeen && (hasInteractedWithNote(note) || initialSessionSeen.has(note.id))) return false;
			const createdMs = Date.parse(note.createdAt);
			return createdMs < sinceMs && createdMs >= lookbackCutoffMs;
		}));
		if (win.entries.length > 0) return;
	}
}

async function loadNextWindow(): Promise<void> {
	if (loading.value || loadingMore.value || exhausted.value || loadError.value) return;
	const gen = loadGeneration;
	loadingMore.value = true;
	loadMoreError.value = false;
	try {
		await loadWindowStep(gen);
	} catch {
		if (gen === loadGeneration) loadMoreError.value = true;
	} finally {
		if (gen === loadGeneration) {
			loadingMore.value = false;
			advanceIfRemoteSyncEmptiedWindows();
		}
	}
}

async function reloadTimeline(): Promise<void> {
	const gen = ++loadGeneration;
	loading.value = true;
	loadingMore.value = false;
	loadError.value = false;
	loadMoreError.value = false;
	exhausted.value = false;
	windows.value = [];
	rawTimeline = createDigestRawTimeline();
	nextWindowIndex = 0;
	anchorNowMs = Date.now();

	sessionReadIds.clear();
	advanceAfterRemoteSync = false;
	initialSessionSeen = seenStore ? seenStore.getSnapshot() : new Set();
	if (seenStore) {
		void seenStore.syncFromRemote().then(ids => applyRemoteSeen(gen, ids)).catch(() => {});
		void seenStore.flush();
	}

	try {
		await loadWindowStep(gen);
	} catch {
		if (gen === loadGeneration) loadError.value = true;
	} finally {
		if (gen === loadGeneration) {
			loading.value = false;
			advanceIfRemoteSyncEmptiedWindows();
		}
	}
}

async function markAllAsRead(): Promise<void> {
	if (seenStore) {
		const ids = windows.value.flatMap(w => w.entries.flatMap(entry => entry.allNoteIds));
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
	loadGeneration++;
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
