import { expect, test, vi } from 'vite-plus/test';
import { participant_targets } from './participants.ts';
import { room_fixture } from './room/fixture.ts';

const signal = new AbortController().signal;

test.each([false, true])(
	'direct session selection uses the chosen ID, not the name or alias (room active: %s)',
	async (active) => {
		const { room, store, host, life } = room_fixture();
		const [lead, api, client] = room.members;
		lead.alias = host.coordinator;
		store.selection = () => ({
			rooms: [room],
			current: active ? room : undefined,
		});
		host.peers = async () => [api, client];

		const targets = await participant_targets(
			host,
			'/room',
			false,
			signal,
		);

		const direct = targets.filter((row) => 'send' in row);
		expect(direct.map((row) => row.name)).toEqual(['Same', 'Same']);
		expect(direct[0].detail).not.toBe(direct[1].detail);
		expect(
			targets
				.filter((row) => 'command' in row)
				.map((row) => row.name),
		).toEqual(active ? [host.everyone, host.coordinator] : []);
		expect(host.deliver).not.toHaveBeenCalled();
		await direct[1].send('Ready');
		expect(host.deliver).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: client.id }),
			'Ready',
			life.signal,
		);
		expect(store.post).not.toHaveBeenCalled();
	},
);

test('scoped mentions offer only saved room commands, including offline aliases', async () => {
	const { room, store, host } = room_fixture();
	host.peers = vi.fn(async () => []);

	const scoped = () =>
		participant_targets(host, '/room', true, signal);

	store.selection = () => ({ rooms: [room] });
	expect(await scoped()).toEqual([]);
	store.selection = () => ({ rooms: [room], current: room });
	const targets = await scoped();
	expect(targets.map((row) => row.name)).toEqual([
		'all',
		'lead',
		'api',
		'client',
	]);
	expect(
		targets.every(
			(row) => 'command' in row && row.command === '/room',
		),
	).toBe(true);
	expect(host.peers).not.toHaveBeenCalled();
	expect(host.deliver).not.toHaveBeenCalled();
});
