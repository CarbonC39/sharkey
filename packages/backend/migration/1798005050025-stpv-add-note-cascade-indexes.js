/*
 * SPDX-FileCopyrightText: Linca and other Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { isConcurrentIndexMigrationEnabled } from './js/migration-config.js';

// note 上有多个 ON DELETE CASCADE 外键，但子表的外键列没有索引，
// 删一条 note 时 RI 触发器会顺序扫描整个子表（删除风暴时 CPU 直接打满）。
// 见 packages/backend/src/models/{NoteEdit,UserNotePining,LatestNote,NoteFavorite,PromoRead}.ts
const indexes = [
	{ name: 'IDX_stpvpatch_note_edit_userId', table: 'note_edit', column: '"userId"' },
	{ name: 'IDX_stpvpatch_note_edit_renoteId', table: 'note_edit', column: '"renoteId"' },
	{ name: 'IDX_stpvpatch_note_edit_replyId', table: 'note_edit', column: '"replyId"' },
	{ name: 'IDX_stpvpatch_user_note_pining_noteId', table: 'user_note_pining', column: '"noteId"' },
	{ name: 'IDX_stpvpatch_latest_note_noteId', table: 'latest_note', column: 'note_id' },
	{ name: 'IDX_stpvpatch_note_favorite_noteId', table: 'note_favorite', column: '"noteId"' },
	{ name: 'IDX_stpvpatch_promo_read_noteId', table: 'promo_read', column: '"noteId"' },
];

export class StpvAddNoteCascadeIndexes1798005050025 {
	name = 'StpvAddNoteCascadeIndexes1798005050025';
	transaction = isConcurrentIndexMigrationEnabled() ? false : undefined;

	async up(queryRunner) {
		const concurrently = isConcurrentIndexMigrationEnabled() ? 'CONCURRENTLY ' : '';
		for (const index of indexes) {
			const [existing] = await queryRunner.query(
				'SELECT indisvalid FROM pg_index WHERE indexrelid = to_regclass(quote_ident($1))',
				[index.name],
			);
			if (existing?.indisvalid) continue;
			// A failed concurrent build may have left an invalid index, even if retried in regular mode.
			if (existing) await queryRunner.query(`DROP INDEX ${concurrently}"${index.name}"`);
			await queryRunner.query(`CREATE INDEX ${concurrently}"${index.name}" ON "${index.table}" (${index.column})`);
		}
	}

	async down(queryRunner) {
		const concurrently = isConcurrentIndexMigrationEnabled() ? 'CONCURRENTLY ' : '';
		for (const index of [...indexes].reverse()) {
			await queryRunner.query(`DROP INDEX ${concurrently}IF EXISTS "${index.name}"`);
		}
	}
}
