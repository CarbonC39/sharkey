/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render } from '@testing-library/vue';
import type * as Misskey from 'misskey-js';
import SkRenoteUsers from '@/components/SkRenoteUsers.vue';

vi.mock('@/i18n.js', () => ({
	i18n: {
		tsx: { _notification: { renotedBySomeUsers: ({ n }: { n: number }) => `${n} 人转发` } },
	},
}));

const renotes = ['alice', 'bob', 'carol', 'dave'].map(username => ({
	id: `renote-${username}`,
	userId: username,
	user: { id: username, username, name: username },
	createdAt: '2026-11-04T12:00:00Z',
})) as Misskey.entities.Note[];

function renderUsers(notes = renotes) {
	return render(SkRenoteUsers, {
		props: { renotes: notes },
		global: {
			directives: { 'user-preview': {} },
			stubs: {
				MkAvatar: {
					props: { user: Object, link: Boolean, preview: Boolean },
					template: '<a :href="`/@${user.username}`" :data-preview="preview" :data-link="link"><img alt=""></a>',
				},
			},
		},
	});
}

afterEach(cleanup);

describe('grouped renote authors', () => {
	test('shows every author as a profile link without an expansion step', () => {
		const view = renderUsers();
		expect(view.getByRole('group', { name: '4 人转发' })).toBeTruthy();
		expect(view.queryByRole('button')).toBeNull();
		expect(view.container.querySelectorAll('img')).toHaveLength(4);
		for (const renote of renotes) {
			const link = view.getByRole('link', { name: renote.user.name! });
			expect(link.getAttribute('href')).toBe(`/@${renote.user.username}`);
			expect(link.getAttribute('data-preview')).toBe('true');
			expect(link.getAttribute('data-link')).toBe('true');
		}
	});

	test('updates the count and visible avatars when a renote is removed', async () => {
		const view = renderUsers();
		await view.rerender({ renotes: renotes.slice(1) });
		expect(view.getByRole('group', { name: '3 人转发' })).toBeTruthy();
		expect(view.getAllByRole('link')).toHaveLength(3);
		expect(view.queryByRole('link', { name: 'alice' })).toBeNull();
	});

	test('hides the header when the last renote is removed', async () => {
		const view = renderUsers();
		await view.rerender({ renotes: [] });
		expect(view.queryByRole('group')).toBeNull();
		expect(view.queryByRole('link')).toBeNull();
	});
});
