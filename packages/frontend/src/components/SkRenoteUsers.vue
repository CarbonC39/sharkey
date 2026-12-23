<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="renotes.length > 0" :class="$style.root" role="group" :aria-label="i18n.tsx._notification.renotedBySomeUsers({ n: renotes.length })">
	<i class="ti ti-repeat" :class="$style.icon" aria-hidden="true"></i>
	<div :class="$style.avatars">
		<MkAvatar
			v-for="renote in renotes"
			:key="renote.userId"
			:class="$style.avatar"
			:user="renote.user"
			:aria-label="renote.user.name ?? renote.user.username"
			link
			preview
		/>
	</div>
	<span :class="$style.label">{{ i18n.tsx._notification.renotedBySomeUsers({ n: renotes.length }) }}</span>
</div>
</template>

<script lang="ts" setup>
import type * as Misskey from 'misskey-js';
import { i18n } from '@/i18n.js';

defineProps<{
	renotes: Misskey.entities.Note[];
}>();
</script>

<style lang="scss" module>
.root {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 4px 6px;
	min-width: 0;
	min-height: 28px;
	line-height: 24px;
	white-space: normal;
}

.icon {
	flex-shrink: 0;
}

.avatars {
	display: flex;
	align-items: center;
	flex-wrap: wrap;
	gap: 4px;
	min-width: 0;
}

.avatar {
	flex: 0 0 22px;
	width: 22px;
	height: 22px;
}

.label {
	min-width: 0;
	overflow-wrap: anywhere;
}
</style>
