/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, within } from '@testing-library/vue';
import type * as Misskey from 'misskey-js';
import SkRenoteUsers from '@/components/SkRenoteUsers.vue';

vi.mock('@/i18n.js', () => ({
	i18n: {
		ts: { groupedRenotesCount: '{count} 人转发' },
		tsx: { groupedRenotesCount: ({ count }: { count: number }) => `${count} 人转发` },
	},
}));
vi.mock('@/filters/user.js', () => ({ userPage: (user: { username: string }) => `/@${user.username}` }));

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
				MkA: { props: ['to'], template: '<a :href="to"><slot/></a>' },
				MkAvatar: { template: '<img alt="">' },
				MkUserName: { props: ['user'], template: '<span>{{ user.name }}</span>' },
				MkTime: { props: ['time'], template: '<time>{{ time }}</time>' },
				I18n: { template: '<span><slot name="count"/> 人转发</span>' },
			},
		},
	});
}

afterEach(cleanup);

describe('grouped renote authors', () => {
	test('previews three authors and expands every author with profile and renote links', async () => {
		const view = renderUsers();
		const toggle = view.getByRole('button', { name: '4 人转发' });
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(view.container.querySelectorAll('img')).toHaveLength(3);
		expect(view.queryByRole('list')).toBeNull();

		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('true');
		expect(view.getByRole('list').id).toBe(toggle.getAttribute('aria-controls'));
		expect(view.getAllByRole('listitem')).toHaveLength(4);
		for (const renote of renotes) {
			expect(within(view.getByRole('list')).getByRole('link', { name: renote.user.name! }).getAttribute('href')).toBe(`/@${renote.user.username}`);
			expect(view.container.querySelector(`a[href="/notes/${renote.id}"]`)).not.toBeNull();
		}

		await fireEvent.click(toggle);
		expect(toggle.getAttribute('aria-expanded')).toBe('false');
		expect(view.queryByRole('list')).toBeNull();
	});

	test('updates the count and expanded authors when a renote is removed', async () => {
		const view = renderUsers();
		await fireEvent.click(view.getByRole('button'));
		await view.rerender({ renotes: renotes.slice(1) });
		expect(view.getByRole('button', { name: '3 人转发' }).getAttribute('aria-expanded')).toBe('true');
		expect(view.getAllByRole('listitem')).toHaveLength(3);
		expect(view.queryByText('alice')).toBeNull();
	});
});
