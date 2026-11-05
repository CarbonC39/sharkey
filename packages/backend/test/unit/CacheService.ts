/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, jest, test } from '@jest/globals';
import { CacheService } from '@/core/CacheService.js';
import type { InternalEventContext, InternalEventTypes } from '@/global/InternalEventService.js';

describe('profile cache invalidation', () => {
	test.each([
		['implicit local', {}, true],
		['explicit local', { isLocal: true }, true],
		['remote', { isLocal: false }, false],
	] as const)('%s profile events invalidate the originating cache only', async (_, context, shouldDelete) => {
		const deleteProfile = jest.fn<(userId: string) => Promise<void>>().mockResolvedValue();
		const service = Object.assign(Object.create(CacheService.prototype), {
			userProfileCache: { delete: deleteProfile },
		});
		const onProfileEvent = Reflect.get(service, 'onProfileEvent') as (
			body: InternalEventTypes['updateUserProfile'],
			type: 'updateUserProfile',
			context: Partial<InternalEventContext>,
		) => Promise<void>;

		await onProfileEvent({ userId: 'alice', keys: ['description'] }, 'updateUserProfile', context);
		expect(deleteProfile).toHaveBeenCalledTimes(shouldDelete ? 1 : 0);
		if (shouldDelete) expect(deleteProfile).toHaveBeenCalledWith('alice');
	});

	test('remote instance mute changes still invalidate local relation entries', async () => {
		const dropMany = jest.fn();
		const deleteProfile = jest.fn();
		const service = Object.assign(Object.create(CacheService.prototype), {
			userProfileCache: { delete: deleteProfile },
			userRelationsCache: {
				entries: () => [
					['alice:bob', { userId: 'alice', targetUserId: 'bob' }],
					['bob:alice', { userId: 'bob', targetUserId: 'alice' }],
					['bob:carol', { userId: 'bob', targetUserId: 'carol' }],
				],
				dropMany,
			},
		});
		await Reflect.get(service, 'onProfileEvent')(
			{ userId: 'alice', keys: ['mutedInstances'] }, 'updateUserProfile', { isLocal: false },
		);
		expect(dropMany).toHaveBeenCalledWith(['alice:bob', 'bob:alice']);
		expect(deleteProfile).not.toHaveBeenCalled();
	});
});
