<!--
SPDX-FileCopyrightText: syuilo and misskey-project
SPDX-License-Identifier: AGPL-3.0-only
-->

<template>
<div v-if="renotes.length > 0" :class="$style.root" role="group" :aria-label="i18n.tsx._notification.renotedBySomeUsers({ n: renotes.length })">
	<div :class="$style.icon"><i class="ti ti-repeat" aria-hidden="true"></i></div>
	<div :class="$style.body">
		<div :class="$style.label">{{ i18n.tsx._notification.renotedBySomeUsers({ n: renotes.length }) }}</div>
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
	</div>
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
	align-items: flex-start;
	gap: 8px;
	box-sizing: border-box;
	min-width: 0;
	max-width: 100%;
	padding: 16px 32px 8px;
}

.icon {
	display: grid;
	place-items: center;
	flex: 0 0 32px;
	height: 32px;
	border-radius: var(--MI-radius-full);
	background: #36d298;
	color: #fff;
	font-size: 15px;
}

.body {
	flex: 1;
	min-width: 0;
}

.label {
	font-size: 0.9em;
	overflow-wrap: anywhere;
}

.avatars {
	display: flex;
	flex-wrap: wrap;
	gap: 8px;
	margin-top: 8px;
}

.avatar {
	flex: 0 0 38px;
	width: 38px;
	height: 38px;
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
