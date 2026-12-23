<!--
SPDX-FileCopyrightText: Sharkey contributors
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div :class="[$style.entry, { [$style.noGap]: noGap }]">
	<DynamicNote
		:class="$style.note"
		:note="entry.note"
		:withHardMute="true"
		:data-scroll-anchor="entry.id"
	/>
	<template v-if="entry.moreNotes.length > 0">
		<div v-if="expanded" :class="$style.moreList">
			<DynamicNote
				v-for="moreNote in entry.moreNotes"
				:key="moreNote.id"
				:class="$style.moreNote"
				:note="moreNote"
				:withHardMute="true"
			/>
		</div>
		<button
			type="button"
			class="_button"
			:class="$style.toggle"
			:aria-expanded="expanded"
			@click="expanded = !expanded"
		>
			<i :class="expanded ? 'ti ti-chevron-up' : 'ti ti-chevron-down'" aria-hidden="true"></i>
			<span>{{ expanded ? i18n.ts._dispatch.hideMore : i18n.tsx._dispatch.moreFromUser({ count: entry.moreNotes.length }) }}</span>
		</button>
	</template>
</div>
</template>

<script lang="ts" setup>
import { ref } from 'vue';
import type { DigestEntry } from '@/utility/digest-timeline.js';
import DynamicNote from '@/components/DynamicNote.vue';
import { i18n } from '@/i18n.js';

defineProps<{
	entry: DigestEntry;
	noGap?: boolean;
}>();

const expanded = ref(false);
</script>

<style lang="scss" module>
.entry {
	background: var(--MI_THEME-panel);
	border-radius: var(--MI-radius);
	overflow: clip;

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
	background: transparent;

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

@container (max-width: 580px) {
	.toggle {
		padding: 10px 26px;
	}
}

@container (max-width: 500px) {
	.toggle {
		padding: 9px 22px;
	}
}

@container (max-width: 480px) {
	.toggle {
		padding: 8px 16px;
	}
}
</style>
