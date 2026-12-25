/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as assert from 'node:assert/strict';
import { api, initTestDb, post, signup } from '../utils.js';
import { loadConfig } from '@/config.js';

const describePgroonga = loadConfig().fulltextSearch?.provider === 'sqlPgroonga' ? describe : describe.skip;

describePgroonga('PGroonga', () => {
	beforeAll(async () => {
		const db = await initTestDb(true);
		try {
			await db.query('CREATE EXTENSION IF NOT EXISTS pgroonga');
			await db.query('CREATE INDEX test_note_pgroonga ON note USING pgroonga ((ARRAY[text, cw]))');
		} finally {
			await db.destroy();
		}
		const root = await signup({ username: 'root' });
		const policies = { canSearchNotes: true } as unknown as Record<string, never>;
		const update = await api('admin/roles/update-default-policies', { policies }, root);
		assert.equal(update.status, 204, JSON.stringify(update.body));
	});

	test('matches text and CW once, with visibility and pagination applied before the limit', async () => {
		const author = await signup();
		const reader = await signup();
		const first = await post(author, { text: '山茶花', cw: '猫' });
		const second = await post(author, { text: '别的内容', cw: '山茶花' });
		const both = await post(author, { text: '山茶花', cw: '山茶花' });
		await post(author, { text: '山茶花', visibility: 'followers' });

		const page = await api('notes/search', { query: '山茶花', host: '.', limit: 3 }, reader);
		assert.equal(page.status, 200, JSON.stringify(page.body));
		assert.deepEqual(page.body.map(note => note.id), [both.id, second.id, first.id]);

		const next = await api('notes/search', { query: '山茶花', order: 'relevance', offset: 1 }, reader);
		assert.equal(next.status, 200);
		assert.deepEqual(next.body.map(note => note.id), [second.id, first.id]);
	});

	test('matches display names and profile descriptions', async () => {
		const author = await signup();
		const reader = await signup();
		await api('i/update', { name: '栀子花', description: '绣球花' }, author);
		for (const query of ['栀子花', '绣球花']) {
			const result = await api('users/search', { query }, reader);
			assert.equal(result.status, 200);
			assert.deepEqual(result.body.map(user => user.id), [author.id]);
		}
	});
});
