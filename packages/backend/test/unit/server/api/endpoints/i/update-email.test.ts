/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { describe, expect, test } from '@jest/globals';
import UpdateEmailEndpoint from '@/server/api/endpoints/i/update-email.js';

describe('api:i/update-email', () => {
	async function runUpdate(email: string | null) {
		const user = { id: 'user-id' };
		const dbProfile: Record<string, any> = {
			userId: user.id,
			email: 'old@example.com',
			emailVerified: true,
			emailVerifyCode: null,
		};
		let cachedProfile: Record<string, any> | undefined = { ...dbProfile };
		const published: any[] = [];
		const emitted: any[] = [];

		const userProfilesRepository = {
			findOneByOrFail: async () => dbProfile,
			update: async (_userId: string, updates: Record<string, any>) => Object.assign(dbProfile, updates),
		};
		const cacheService = {
			userProfileCache: {
				fetch: async () => cachedProfile ??= { ...dbProfile },
				delete: async () => { cachedProfile = undefined; },
			},
		};
		const internalEventService = {
			emit: async (type: string, body: Record<string, any>) => {
				emitted.push({ type, body });
				if (type === 'updateUserProfile') await cacheService.userProfileCache.delete();
			},
		};
		const endpoint = new UpdateEmailEndpoint(
			{ url: 'https://example.com' } as any,
			{ emailRequiredForSignup: false } as any,
			userProfilesRepository as any,
			{
				pack: async () => {
					const profile = await cacheService.userProfileCache.fetch();
					return { email: profile.email, emailVerified: profile.emailVerified };
				},
			} as any,
			{ validateEmailForAccount: async () => ({ available: true }), sendEmail: async () => undefined } as any,
			{ checkPassword: async () => true, check2FA: async () => true } as any,
			{ publishMainStream: async (_userId: string, type: string, payload: unknown) => published.push({ type, payload }) } as any,
			cacheService as any,
			internalEventService as any,
		);

		const response = await endpoint.exec({ password: 'password', email }, user as any, null);
		return { response, published, emitted, dbProfile };
	}

	test('sets email using fresh profile data for the response and meUpdated event', async () => {
		const { response, published, dbProfile } = await runUpdate('new@example.com');

		expect(dbProfile.email).toBe('new@example.com');
		expect(response.email).toBe('new@example.com');
		expect(published).toEqual([{ type: 'meUpdated', payload: response }]);
		expect(published[0].payload.email).toBe('new@example.com');
	});

	test('clears email using fresh profile data for the response and meUpdated event', async () => {
		const { response, published, dbProfile } = await runUpdate(null);

		expect(dbProfile.email).toBeNull();
		expect(response.email).toBeNull();
		expect(published).toEqual([{ type: 'meUpdated', payload: response }]);
		expect(published[0].payload.email).toBeNull();
	});
});
