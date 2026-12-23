<!--
SPDX-FileCopyrightText: Sharkey contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<component :is="prefer.s.enablePullToRefresh ? MkPullToRefresh : 'div'" :refresher="() => reloadTimeline()">
	<div ref="rootEl" :class="[$style.root, { [$style.noGap]: noGap }]">
		<div v-if="staleRefreshAvailable" :class="$style.new">
			<button type="button" class="_buttonPrimary" :class="$style.newButton" :disabled="refreshing" @click="refreshFromTop">
				{{ i18n.ts.reload }}
			</button>
		</div>

		<MkLoading v-if="loading && items.length === 0"/>
		<MkError v-else-if="loadError && items.length === 0" @retry="reloadTimeline()"/>
		<MkResult v-else-if="items.length === 0" type="empty" :text="i18n.ts.noNotes"/>
		<div v-else :class="{ '_gaps': !noGap }">
			<div
				v-for="note in items"
				:key="note.id"
				:ref="el => setNoteElement(note.id, el)"
				:data-stroll-note-id="note.id"
				@click.capture="onNoteClick($event, note.id)"
			>
				<DynamicNote :key="`${refreshVersion}:${note.id}`" :class="$style.note" :note="note" :withHardMute="true" :data-scroll-anchor="note.id" @reaction="markRead(note.id)"/>
			</div>
		</div>

		<div v-if="more || loadingMore || loadMoreError" ref="sentinelEl" :class="$style.footer">
			<MkLoading v-if="loadingMore"/>
			<MkError v-else-if="loadMoreError" @retry="fetchMore()"/>
			<MkButton v-else :class="$style.more" primary rounded :disabled="refreshing" @click="fetchMore()">{{ i18n.ts.loadMore }}</MkButton>
		</div>
	</div>
</component>
</template>

<script lang="ts" setup>
import { computed, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, useTemplateRef, watch } from 'vue';
import { getScrollContainer } from '@@/js/scroll.js';
import type { ComponentPublicInstance } from 'vue';
import type * as Misskey from 'misskey-js';
import DynamicNote from '@/components/DynamicNote.vue';
import MkButton from '@/components/MkButton.vue';
import MkPullToRefresh from '@/components/MkPullToRefresh.vue';
import { $i } from '@/i.js';
import { i18n } from '@/i18n.js';
import { prefer } from '@/preferences.js';
import { getSharedDigestSeenStore } from '@/utility/digest-seen.js';
import { misskeyApi } from '@/utility/misskey-api.js';

const INITIAL_LIMIT = 15;
const MORE_LIMIT = 20;
const STALE_COOLDOWN_MS = 5 * 60_000;
const NEAR_TOP_THRESHOLD_PX = 100;
const EXPOSURE_RATIO = 0.5;
const EXPOSURE_DWELL_MS = 1000;
const MAX_EXPOSED_IDS = 200;
const REFRESH_CHECK_DEDUP_MS = 1000;

const props = withDefaults(defineProps<{
	scope?: 'all' | 'remote' | 'local';
	unfollowedOnly?: boolean;
	rankingMode?: 'balanced' | 'popular';
	matchProfileLang?: boolean;
	windowDays?: 3 | 7;
	withBots?: boolean;
	withSensitive?: boolean;
	onlyFiles?: boolean;
	showSeen?: boolean;
}>(), {
	scope: 'all',
	unfollowedOnly: true,
	rankingMode: 'balanced',
	matchProfileLang: true,
	windowDays: 3,
	withBots: false,
	withSensitive: true,
	onlyFiles: false,
	showSeen: false,
});

const noGap = !prefer.s.showGapBetweenNotesInTimeline;
const rootEl = useTemplateRef<HTMLElement>('rootEl');
const sentinelEl = useTemplateRef<HTMLElement>('sentinelEl');
const items = ref<Misskey.entities.Note[]>([]);
const refreshVersion = ref(0);
const loading = ref(true);
const loadingMore = ref(false);
const refreshing = ref(false);
const loadError = ref(false);
const loadMoreError = ref(false);
const more = ref(false);
const staleRefreshAvailable = ref(false);
const isActive = ref(true);
const canFetchMore = computed(() => isActive.value && !loading.value && !loadingMore.value && !refreshing.value && !loadError.value && more.value);
const seenStore = $i ? getSharedDigestSeenStore($i.id) : null;
const exposedIds = new Set<string>();
const noteElements = new Map<string, HTMLElement>();
const dwellTimers = new Map<string, number>();

const queryOptions = computed(() => ({
	scope: props.scope,
	unfollowedOnly: props.unfollowedOnly,
	rankingMode: props.rankingMode,
	matchProfileLang: props.matchProfileLang,
	windowDays: props.windowDays,
	withBots: props.withBots,
	withFiles: props.onlyFiles,
	showSeen: props.showSeen,
}));

let activeQuery = queryOptions.value;
let activeDeprioritizeIds: string[] = [];
let loadGeneration = 0;
let lastLoadedAt = 0;
let lastCheckAt = 0;
let exposureObserver: IntersectionObserver | null = null;
let sentinelObserver: IntersectionObserver | null = null;

function markRead(noteId: string) {
	seenStore?.markSeen([noteId]);
}

function onNoteClick(ev: MouseEvent, noteId: string) {
	const target = ev.target;
	if (!(target instanceof Element)) return;
	const link = target.closest('a[href]');
	if (link?.getAttribute('href')?.startsWith('/notes/')) {
		markRead(noteId);
	}
}

function clearDwellTimer(noteId: string) {
	window.clearTimeout(dwellTimers.get(noteId));
	dwellTimers.delete(noteId);
}

function setNoteElement(noteId: string, el: Element | ComponentPublicInstance | null) {
	const previous = noteElements.get(noteId);
	if (previous === el) return;
	if (previous) {
		exposureObserver?.unobserve(previous);
		clearDwellTimer(noteId);
		noteElements.delete(noteId);
	}
	if (el instanceof HTMLElement) {
		noteElements.set(noteId, el);
		exposureObserver?.observe(el);
	}
}

function updateExposureObserver() {
	exposureObserver?.disconnect();
	exposureObserver = null;
	for (const timer of dwellTimers.values()) window.clearTimeout(timer);
	dwellTimers.clear();

	if (!isActive.value || window.document.visibilityState !== 'visible' || typeof window.IntersectionObserver === 'undefined') return;
	exposureObserver = new IntersectionObserver((entries, observer) => {
		if (observer !== exposureObserver || !isActive.value || window.document.visibilityState !== 'visible') return;
		for (const entry of entries) {
			if (!(entry.target instanceof HTMLElement)) continue;
			const noteId = entry.target.dataset.strollNoteId;
			if (noteId == null || noteElements.get(noteId) !== entry.target) continue;
			if (entry.intersectionRatio < EXPOSURE_RATIO) {
				clearDwellTimer(noteId);
			} else if (!exposedIds.has(noteId) && !dwellTimers.has(noteId)) {
				dwellTimers.set(noteId, window.setTimeout(() => {
					dwellTimers.delete(noteId);
					if (!isActive.value || window.document.visibilityState !== 'visible') return;

					exposedIds.add(noteId);
					const oldest = exposedIds.values().next().value;
					if (exposedIds.size > MAX_EXPOSED_IDS && oldest !== undefined) exposedIds.delete(oldest);
				}, EXPOSURE_DWELL_MS));
			}
		}
	}, { threshold: [0, EXPOSURE_RATIO] });

	for (const el of noteElements.values()) exposureObserver.observe(el);
}

type StrollRequest = typeof queryOptions.value & {
	deprioritizeIds: string[];
	excludeIds: string[];
	offset: number;
	limit: number;
};

function requestPage(query: typeof queryOptions.value, deprioritizeIds: string[], limit: number, excludeIds: string[] = []) {
	return misskeyApi<Misskey.entities.Note[], 'notes/stroll-timeline', StrollRequest>('notes/stroll-timeline', {
		...query,
		deprioritizeIds,
		excludeIds,
		offset: 0,
		limit,
	});
}

async function fetchMore(): Promise<void> {
	if (!canFetchMore.value) return;

	const gen = loadGeneration;
	loadingMore.value = true;
	loadMoreError.value = false;
	try {
		const displayedIds = items.value.map(note => note.id);
		const res = await requestPage(activeQuery, activeDeprioritizeIds, MORE_LIMIT, displayedIds.slice(-300));
		if (gen !== loadGeneration) return;

		const knownIds = new Set(displayedIds);
		for (const note of res) {
			if (knownIds.has(note.id)) continue;
			knownIds.add(note.id);
			items.value.push(note);
		}
		more.value = res.length === MORE_LIMIT && items.value.length > displayedIds.length;
	} catch {
		if (gen === loadGeneration) loadMoreError.value = true;
	} finally {
		if (gen === loadGeneration) loadingMore.value = false;
	}
}

async function loadFirstPage({ silent, reset }: { silent: boolean; reset: boolean }): Promise<void> {
	const gen = ++loadGeneration;
	const query = queryOptions.value;
	const deprioritizeIds = Array.from(exposedIds).slice(-MAX_EXPOSED_IDS);
	if (reset) {
		activeQuery = query;
		items.value = [];
		more.value = false;
		loadError.value = false;
		loadMoreError.value = false;
		staleRefreshAvailable.value = false;
		lastLoadedAt = 0;
	}
	loading.value = !silent && items.value.length === 0;
	refreshing.value = !loading.value;
	loadingMore.value = false;

	try {
		await seenStore?.flush({ timeoutMs: 1500 }).catch(() => {});
		if (gen !== loadGeneration) return;

		const res = await requestPage(query, deprioritizeIds, INITIAL_LIMIT);
		if (gen !== loadGeneration) return;

		// Keep the pagination snapshot tied to the displayed first page.
		activeQuery = query;
		activeDeprioritizeIds = deprioritizeIds;
		items.value = res;
		refreshVersion.value++;
		more.value = res.length === INITIAL_LIMIT;
		lastLoadedAt = Date.now();
		staleRefreshAvailable.value = false;
		loadError.value = false;
		loadMoreError.value = false;
	} catch {
		if (gen === loadGeneration && !silent && items.value.length === 0) loadError.value = true;
	} finally {
		if (gen === loadGeneration) {
			loading.value = false;
			refreshing.value = false;
		}
	}
}

function reloadTimeline() {
	return loadFirstPage({ silent: false, reset: false });
}

function silentRefresh() {
	return loadFirstPage({ silent: true, reset: false });
}

function refreshFromTop() {
	const container = getScrollContainer(rootEl.value);
	if (container) container.scrollTo({ top: 0 });
	else window.scrollTo({ top: 0 });
	void reloadTimeline();
}

function maybeAutoRefresh() {
	if (!isActive.value || window.document.visibilityState !== 'visible' || loading.value || refreshing.value) return;
	const now = Date.now();
	if (now - lastCheckAt < REFRESH_CHECK_DEDUP_MS) return;
	lastCheckAt = now;
	if (lastLoadedAt === 0 || now - lastLoadedAt < STALE_COOLDOWN_MS) return;

	const container = getScrollContainer(rootEl.value);
	const scrollTop = container ? container.scrollTop : window.scrollY;
	if (scrollTop <= NEAR_TOP_THRESHOLD_PX) {
		void silentRefresh();
	} else {
		staleRefreshAvailable.value = true;
	}
}

function onVisibilityChange() {
	updateExposureObserver();
	if (window.document.visibilityState === 'hidden') {
		void seenStore?.flush().catch(() => {});
	} else {
		maybeAutoRefresh();
	}
}

const canAutoFetchMore = computed(() => prefer.r.enableInfiniteScroll.value && canFetchMore.value && !loadMoreError.value);

watch([sentinelEl, canAutoFetchMore], ([el, enabled]) => {
	sentinelObserver?.disconnect();
	if (el && enabled) sentinelObserver?.observe(el);
}, { flush: 'post' });

watch([queryOptions, () => props.withSensitive], () => {
	void loadFirstPage({ silent: false, reset: true });
});

onMounted(() => {
	isActive.value = true;
	updateExposureObserver();
	if (typeof window.IntersectionObserver !== 'undefined') {
		sentinelObserver = new IntersectionObserver(entries => {
			if (canAutoFetchMore.value && entries.some(entry => entry.isIntersecting && entry.target === sentinelEl.value)) {
				void fetchMore();
			}
		}, { rootMargin: '320px 0px' });
	}
	window.document.addEventListener('visibilitychange', onVisibilityChange);
	void reloadTimeline();
});

onActivated(() => {
	isActive.value = true;
	updateExposureObserver();
	maybeAutoRefresh();
});

onDeactivated(() => {
	isActive.value = false;
	updateExposureObserver();
});

onBeforeUnmount(() => {
	isActive.value = false;
	loadGeneration++;
	updateExposureObserver();
	sentinelObserver?.disconnect();
	window.document.removeEventListener('visibilitychange', onVisibilityChange);
	void seenStore?.flush().catch(() => {});
});

defineExpose({ reloadTimeline });
</script>

<style lang="scss" module>
.root {
	container-type: inline-size;

	&.noGap {
		background: var(--MI_THEME-panel);

		.note:not(:empty) {
			border-bottom: solid 0.5px var(--MI_THEME-divider);
		}
	}

	&:not(.noGap) {
		background: var(--MI-universal-timeline-bg, var(--MI_THEME-bg));

		.note {
			background: var(--MI_THEME-panel);
			border-radius: var(--MI-radius);
		}
	}
}

.new {
	position: sticky;
	top: calc(var(--MI-stickyTop, 0px) + 16px);
	z-index: 1000;
	width: 100%;
	margin: calc(-0.675em - 8px) 0;
}

.newButton {
	display: block;
	margin: 0 auto;
	padding: 8px 16px;
	border-radius: var(--MI-radius-xl);
}

.footer {
	padding: 16px 0;
}

.more {
	margin-left: auto;
	margin-right: auto;
}
</style>
