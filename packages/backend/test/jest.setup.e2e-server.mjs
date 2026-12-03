/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// The .mjs entry makes Jest use import conditions for the backend's ESM dependencies.
export { default } from '../built-test/entry.js';
