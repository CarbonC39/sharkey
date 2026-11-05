<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="renotes.length > 0" :class="$style.root">
	<div :class="$style.header">
		<i class="ti ti-repeat" aria-hidden="true"></i>
		<div :class="$style.avatars">
			<MkA
				v-for="renote in previewRenotes"
				:key="renote.id"
				v-user-preview="renote.userId"
				:to="userPage(renote.user)"
				:aria-label="renote.user.name ?? renote.user.username"
				:class="$style.avatarLink"
			>
				<MkAvatar :user="renote.user" :class="$style.avatar"/>
			</MkA>
		</div>
		<button
			type="button"
			class="_button"
			:class="$style.toggle"
			:aria-expanded="expanded"
			:aria-controls="listId"
			:aria-label="countLabel"
			@click="expanded = !expanded"
		>
			<I18n :src="i18n.ts.groupedRenotesCount" tag="span" :class="$style.countText">
				<template #count>{{ renotes.length }}</template>
			</I18n>
			<i :class="['ti', expanded ? 'ti-chevron-up' : 'ti-chevron-down']" aria-hidden="true"></i>
		</button>
	</div>

	<ul v-if="expanded" :id="listId" :class="$style.list">
		<li v-for="renote in renotes" :key="renote.id" :class="$style.listItem">
			<MkA v-user-preview="renote.userId" :to="userPage(renote.user)" :class="$style.userLink">
				<MkAvatar :user="renote.user" :class="$style.listAvatar"/>
				<MkUserName :user="renote.user" :nowrap="false" :class="$style.username"/>
			</MkA>
			<MkA :to="`/notes/${renote.id}`" :class="$style.timeLink">
				<MkTime :time="renote.createdAt"/>
			</MkA>
		</li>
	</ul>
</div>
</template>

<script lang="ts" setup>
import { computed, ref, useId } from 'vue';
import * as Misskey from 'misskey-js';
import { i18n } from '@/i18n.js';
import { userPage } from '@/filters/user.js';

const props = defineProps<{
	renotes: Misskey.entities.Note[];
}>();

const expanded = ref(false);
const listId = `renote-users-${useId()}`;
const previewRenotes = computed(() => props.renotes.slice(0, 3));
const countLabel = computed(() => i18n.tsx.groupedRenotesCount({ count: props.renotes.length }));
</script>

<style lang="scss" module>
.root {
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	padding: 16px 32px 8px;
}

.header {
	display: flex;
	align-items: center;
	gap: 6px;
	min-width: 0;
	max-width: 100%;
	color: var(--MI_THEME-renote);
	font-size: 0.9em;
}

.avatars {
	display: flex;
	flex: 0 0 auto;
	align-items: center;
}

.avatarLink {
	display: block;
	width: 20px;
	height: 20px;
	margin-right: -4px;
	border: 1px solid var(--MI_THEME-panel);
	border-radius: 50%;
	overflow: hidden;

	&:last-child {
		margin-right: 0;
	}
}

.avatar {
	display: block;
	width: 100%;
	height: 100%;
}

.toggle {
	display: flex;
	align-items: center;
	gap: 4px;
	flex: 0 1 auto;
	min-width: 0;
	max-width: 100%;
	padding: 2px 4px;
	border-radius: 4px;
	color: inherit;
	text-align: left;

	&:hover {
		background: var(--MI_THEME-panelHighlight);
	}

	> i {
		flex: 0 0 auto;
	}
}

.countText {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}

.list {
	display: grid;
	gap: 2px;
	margin: 6px 0 0;
	padding: 0;
	list-style: none;
}

.listItem {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	min-width: 0;
	padding: 3px 4px;
	border-radius: 4px;

	&:hover {
		background: var(--MI_THEME-panelHighlight);
	}
}

.userLink {
	display: flex;
	align-items: center;
	gap: 6px;
	flex: 1 1 auto;
	min-width: 0;
	overflow: hidden;
}

.listAvatar {
	flex: 0 0 auto;
	width: 22px;
	height: 22px;
}

.username {
	min-width: 0;
	overflow-wrap: anywhere;
}

.timeLink {
	flex: 0 0 auto;
	font-size: 0.85em;
	white-space: nowrap;
}

@container (max-width: 580px) {
	.root { padding: 12px 26px 8px; }
}

@container (max-width: 500px) {
	.root { padding: 10px 22px 8px; }
}

@container (max-width: 480px) {
	.root { padding: 8px 16px; }
}
</style>
