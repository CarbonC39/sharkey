/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { describe, expect, test, jest } from '@jest/globals';
import Update from '@/server/api/endpoints/i/update.js';

describe('api:i/update', () => {
	test.each([
		['change description', { description: 'new description' }, 'new description', ['description', 'verifiedLinks'], { description: 'new description' }],
		['clear description', { description: null }, null, ['description', 'verifiedLinks'], { description: null }],
		['change location', { location: 'New York' }, 'old description', ['location', 'verifiedLinks'], { description: 'old description', location: 'New York' }],
		['clear location', { location: null }, 'old description', ['location', 'verifiedLinks'], { description: 'old description', location: null }],
		['add profile field', { fields: [{ name: 'site', value: 'https://example.test' }] }, 'old description', ['fields', 'verifiedLinks'], { description: 'old description', fields: [{ name: 'site', value: 'https://example.test' }] }],
		['clear profile fields', { fields: [] }, 'old description', ['fields', 'verifiedLinks'], { description: 'old description', fields: [] }],
	] as const)('%s refreshes the warm profile cache and publishes the updated profile', async (_label, params, expectedDescription, expectedKeys, expectedEvent) => {
		const user = {
			id: 'user-id',
			username: 'alice',
			name: null,
			isLocked: false,
			isModerator: false,
			movedToUri: null,
			fields: [],
		} as any;
		const databaseProfile: any = {
			description: 'old description',
			fields: 'fields' in params ? [{ name: 'site', value: 'https://old.example.test' }] : [],
			location: 'Old location',
			followedMessage: null,
		};
		let cachedProfile = { ...databaseProfile };
		const usersRepository = { update: jest.fn(async () => {}) };
		const userProfilesRepository = {
			update: jest.fn(async (_id: string, updates: Record<string, unknown>) => {
				Object.assign(databaseProfile, updates);
			}),
		};
		const internalEventService = {
			emit: jest.fn(async (event: string, payload: { userId: string; keys?: string[] }) => {
				if (event === 'updateUserProfile') {
					// Simulate the cache eviction listener refilling from the updated repository row.
					cachedProfile = { ...databaseProfile };
				}
			}),
		};
		const cacheService = {
			userProfileCache: { fetch: jest.fn(async () => cachedProfile) },
			findLocalUserById: jest.fn(async () => user),
		};
		const userEntityService = {
			genLocalUserUri: jest.fn(() => 'https://example.test/users/alice'),
			pack: jest.fn(async () => ({
				description: cachedProfile.description,
				location: cachedProfile.location,
				fields: cachedProfile.fields,
			})),
		};
		const globalEventService = { publishMainStream: jest.fn(async (..._args: any[]) => {}) };
		const accountUpdateService = { publishToFollowers: jest.fn(async () => {}) };
		const queueService = { createUpdateUserTagsJob: jest.fn(async () => {}) };
		const endpoint = new Update(
			{ url: 'https://example.test', maxBioLength: 500 } as any,
			{} as any,
			usersRepository as any,
			userProfilesRepository as any,
			{} as any,
			{} as any,
			userEntityService as any,
			{} as any,
			globalEventService as any,
			{} as any,
			accountUpdateService as any,
			{} as any,
			{} as any,
			{} as any,
			{} as any,
			cacheService as any,
			{ getHtml: jest.fn(async () => '') } as any,
			{} as any,
			{} as any,
			queueService as any,
			internalEventService as any,
		);

		const result = await endpoint.exec(params, user, null);

		expect(result.description).toBe(expectedDescription);
		if ('location' in expectedEvent) expect(result.location).toBe(expectedEvent.location);
		if ('fields' in expectedEvent) expect(result.fields).toEqual(expectedEvent.fields);
		expect(internalEventService.emit).toHaveBeenCalledWith('updateUserProfile', {
			userId: user.id,
			keys: [...expectedKeys],
		});
		expect(globalEventService.publishMainStream).toHaveBeenCalledWith(user.id, 'meUpdated', expect.objectContaining(expectedEvent));
	});
});
