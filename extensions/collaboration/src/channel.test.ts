import type { ExtensionContext, ExtensionFeedRow } from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { room_channel } from './channel.ts';
import { room_fixture } from './room/fixture.ts';
import { manage_rooms, share_view } from './room/manager.ts';

function channel_fixture() {
	const fixture = room_fixture();
	const { room, store, host, life } = fixture;
	store.selection = () => ({ rooms: [room], current: room });
	store.active = () => room.id;

	const panel = vi.fn<ExtensionContext['ui']['panel']>(
		async () => undefined,
	);

	const ctx: ExtensionContext = {
		cwd: '/project',
		signal: life.signal,
		set_status: vi.fn(),
		after_command: vi.fn(),
		storage: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
		secrets: { get: vi.fn(), set: vi.fn(), delete: vi.fn() },
		ui: {
			watch_theme: vi.fn(),
			panel,
			view_conversation: vi.fn(),
			saved_conversations: () => [],
			parent_conversation: () => undefined,
			resume_conversation: vi.fn(),
			form: vi.fn(),
			confirm: vi.fn(),
			select: vi.fn(),
			input: vi.fn(),
			secret: vi.fn(),
			notify: vi.fn(),
		},
	};

	const command = (args: string) =>
		manage_rooms(host, args, ctx, vi.fn());

	return { ...fixture, ctx, panel, command };
}

test('the room command and a named room open the workspace, list and history keep their panels', async () => {
	const { ctx, room, panel, command, store } = channel_fixture();

	const view = vi.fn<NonNullable<ExtensionContext['ui']['view']>>(
		async () => {},
	);

	ctx.ui.view = view;
	await command('');
	await command(room.name);
	expect(view).toHaveBeenCalledTimes(2);
	expect(store.select).toHaveBeenCalledWith('lead', room.id);
	await command('list');
	await command('history');
	expect(panel.mock.calls.map(([spec]) => spec.kind)).toEqual([
		'pick',
		'feed',
	]);
});

test('room listening and responsibility commands act on the selected room and cancel on a switch', async () => {
	const { command, panel, room, store } = channel_fixture();
	await command('listen on');
	expect(store.listen).toHaveBeenCalledWith(room.id, true);
	await command('responsibility @api Maintain the client SDK');
	expect(store.responsibility).toHaveBeenCalledWith(
		room.id,
		'api',
		'Maintain the client SDK',
	);
	panel.mockResolvedValueOnce('api').mockResolvedValueOnce('');
	await command('responsibility');
	expect(store.responsibility).toHaveBeenLastCalledWith(
		room.id,
		'api',
		'',
	);
	panel.mockImplementationOnce(async () => {
		store.active = () => 'other';

		return 'off';
	});
	expect(await command('listen')).toContain('Room changed');
	expect(store.listen).toHaveBeenCalledOnce();
});

test('the member report identifies this session and reachable peers', async () => {
	const { command } = channel_fixture();
	expect(await command('members')).toMatchObject({
		title: 'Room',
		sections: [
			{
				rows: expect.arrayContaining([
					expect.objectContaining({ value: 'this session' }),
					expect.objectContaining({
						value: 'online',
						tone: 'success',
					}),
				]),
			},
		],
	});
});

test('the selected room opens the channel, list still manages, and a post never wakes a member', async () => {
	const { command, panel, store, host } = channel_fixture();
	await command('');
	expect(panel.mock.calls[0][0].kind).toBe('feed');
	await command('list');
	expect(panel.mock.calls[1][0].kind).toBe('pick');
	expect(await command('post @api ready • set')).toBe(
		'Posted to release. Nobody was notified.',
	);
	expect(store.post).toHaveBeenCalledWith(
		'one',
		'lead',
		'all',
		'@api ready • set',
		[],
		{ role: 'user' },
	);
	expect(host.deliver).not.toHaveBeenCalled();
	await command('@api ready');
	expect(host.deliver).toHaveBeenCalledTimes(1);
	expect(vi.mocked(host.deliver).mock.calls[0][0].id).toBe('api');
});

test('sharing picks one saved view even when titles repeat and never follows a room switch', async () => {
	const { host, room, ctx, panel, store } = channel_fixture();

	const view = {
		type: 'view',
		name: 'Ticket',
		template: '<Text>{data}</Text>',
		data: 'A7',
	} as const;

	const share = () =>
		share_view(
			host,
			room,
			[
				{
					role: 'assistant',
					text: 'private',
					parts: [view, { ...view, data: 'B2' }],
				},
			],
			ctx,
		);

	await share();
	expect(store.post).not.toHaveBeenCalled();
	const [picker] = panel.mock.calls[0];

	if (picker.kind !== 'pick') throw new Error('Missing view picker');
	panel.mockResolvedValueOnce(picker.options[1].id);
	await share();
	expect(store.post).toHaveBeenCalledWith(
		room.id,
		host.self().id,
		host.everyone,
		'Ticket',
		[],
		{ role: 'user', parts: [view] },
	);
	panel.mockImplementationOnce(async () => {
		store.active = () => 'another';

		return picker.options[0].id;
	});
	await share();
	expect(store.post).toHaveBeenCalledTimes(1);
	expect(host.deliver).not.toHaveBeenCalled();
});

test('a post draft cannot be delivered after a room switch', async () => {
	const { command, panel, store } = channel_fixture();
	panel.mockImplementationOnce(async () => {
		store.active = () => 'two';

		return 'private draft';
	});
	await command('post');
	expect(store.post).not.toHaveBeenCalled();
});

test('presence follows reconnects without new posts and stops on session switch', async () => {
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const { host, room, life, store } = channel_fixture();
	const unsubscribe = vi.fn();

	const feed = room_channel(
		host,
		room,
		(show) => {
			show(room);

			return unsubscribe;
		},
		new AbortController().signal,
	);

	const show = vi.fn<(rows?: readonly ExtensionFeedRow[]) => void>();
	const close = feed.subscribe(show);
	const detail = () => show.mock.calls.at(-1)?.[0]?.[0].detail;
	await vi.advanceTimersByTimeAsync(0);
	expect(detail()).toContain('@api: session │ online');
	host.peers = async () => [];
	await vi.advanceTimersToNextTimerAsync();
	expect(detail()).toContain('@api: session │ disconnected');
	host.peers = async () => room.members;
	await vi.advanceTimersToNextTimerAsync();
	expect(detail()).toContain('@api: session │ online');
	life.abort();
	expect(detail()).toBeUndefined();
	close();
	expect(unsubscribe).toHaveBeenCalledTimes(1);
	expect(vi.getTimerCount()).toBe(0);
	expect(store.pending).not.toHaveBeenCalled();
	expect(host.deliver).not.toHaveBeenCalled();
});
