-- SPDX-License-Identifier: AGPL-3.0-only
-- Opt-in setup for fulltextSearch.provider: sqlPgroonga. Run with psql outside a transaction.
\set ON_ERROR_STOP on
CREATE EXTENSION IF NOT EXISTS pgroonga;

-- A failed concurrent build can leave an invalid index. Only repair our own indexes.
SELECT format('DROP INDEX CONCURRENTLY %s', indexrelid::regclass)
FROM pg_index
WHERE NOT indisvalid AND indexrelid IN (
    to_regclass('lomia_note_text_cw_pgroonga'),
    to_regclass('lomia_user_name_pgroonga'),
    to_regclass('lomia_user_profile_description_pgroonga')
)
\gexec

CREATE INDEX CONCURRENTLY IF NOT EXISTS lomia_note_text_cw_pgroonga
    ON note USING pgroonga ((ARRAY[text, cw]));
CREATE INDEX CONCURRENTLY IF NOT EXISTS lomia_user_name_pgroonga
    ON "user" USING pgroonga ((name::text));
CREATE INDEX CONCURRENTLY IF NOT EXISTS lomia_user_profile_description_pgroonga
    ON user_profile USING pgroonga (description);

ANALYZE note;
ANALYZE "user";
ANALYZE user_profile;
