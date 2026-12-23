/*
 * SPDX-FileCopyrightText: Sharkey contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { jest } from '@jest/globals';
import type { CacheService } from '@/core/CacheService.js';
import type { NoteEntityService } from '@/core/entities/NoteEntityService.js';
import type { MainEventPayload } from '@/core/GlobalEventService.js';
import type { Connection } from '@/server/api/stream/Connection.js';
import { MainChannelService } from '@/server/api/stream/channels/main.js';

describe('main channel registry updates', () => {
	const event = {
		type: 'registryUpdated',
		body: { scope: ['client', 'digest'], key: 'seen:2026-12-22', value: ['note'] },
	} satisfies MainEventPayload;

	async function dispatchRegistryUpdate(token: Connection['client']['token']) {
		const sendMessageToWs = jest.fn();
		const on = jest.fn<(eventName: string, handler: (data: MainEventPayload) => Promise<void>) => void>();
		const connection = {
			client: { token },
			user: { id: 'user' },
			subscriber: { on },
			sendMessageToWs,
		} as unknown as Connection;
		const service = new MainChannelService({} as NoteEntityService, {} as CacheService);
		const channel = service.create('channel-id', connection);

		expect(await channel.init()).toBe(true);
		expect(on).toHaveBeenCalledWith('mainStream:user', expect.any(Function));
		await on.mock.calls[0][1](event);
		return sendMessageToWs;
	}

	test('blocks native registry updates for third-party access tokens', async () => {
		const token = { id: 'access-token' } as NonNullable<Connection['client']['token']>;
		const sendMessageToWs = await dispatchRegistryUpdate(token);
		expect(sendMessageToWs).not.toHaveBeenCalled();
	});

	test('forwards native registry updates to native clients', async () => {
		const sendMessageToWs = await dispatchRegistryUpdate(null);
		expect(sendMessageToWs).toHaveBeenCalledWith('channel', { id: 'channel-id', ...event });
	});
});
