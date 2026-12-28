import { expect, test, vi } from 'vite-plus/test';
import { plan_tools } from './plan/tools.ts';
import { room_fixture } from './room/fixture.ts';
import type { RoomRecord } from './types.ts';

const signal = new AbortController().signal;

function recruitment() {
	const { host, store, life, room } = room_fixture();
	const [self, peer, worker] = room.members;
	const agent = { ...worker, kind: 'agent' as const, owner: self.id };
	const rooms: RoomRecord[] = [];
	let selected: string | undefined;
	host.peers = async () => [peer];
	host.agents = () => [agent];
	store.list = (session) =>
		rooms.filter((r) => r.members.some((m) => m.id === session));
	store.active = () => selected;
	store.select = vi.fn((_session, id) => {
		selected = id;
	});
	store.create = vi.fn((name, coordinator) => {
		const created = {
			id: 'created',
			name,
			coordinator: coordinator.id,
			members: [coordinator],
		};

		rooms.push(created);
		selected = created.id;

		return created;
	});
	store.invite = vi.fn((id, member) => {
		rooms.find((r) => r.id === id)!.members.push(member);
	});
	const tools = plan_tools(host);
	const create = tools.find((tool) => tool.name === 'room_create')!;
	const invite = tools.find((tool) => tool.name === 'room_invite')!;

	return {
		host,
		store,
		life,
		self,
		peer,
		agent,
		rooms,
		create,
		invite,
	};
}

test('one tool snapshot can create from zero rooms and recruit same-name sessions and agents by ID', async () => {
	const { host, store, self, peer, agent, rooms, create, invite } =
		recruitment();

	expect(create.inherit).toBe(false);
	expect(invite.inherit).toBe(false);

	const { room } = JSON.parse(
		(await create.run({ name: 'release' }, signal)).text,
	);

	expect(rooms[0].members).toEqual([
		{ ...self, alias: host.coordinator },
	]);
	expect(store.active(self.id)).toBeUndefined();
	const listed = await invite.run({ room }, signal);
	expect(JSON.parse(listed.text).candidates).toMatchObject([
		{ id: peer.id, kind: 'session', name: 'Same' },
		{ id: agent.id, kind: 'agent', name: 'Same' },
	]);
	expect(
		(await invite.run({ room, member: peer.name }, signal)).is_error,
	).toBe(true);
	expect(store.invite).not.toHaveBeenCalled();

	for (const member of [agent.id, peer.id])
		expect(
			(await invite.run({ room, member }, signal)).is_error,
		).toBeFalsy();
	expect(rooms[0].members.slice(1)).toEqual([
		{ ...agent, alias: 'Same' },
		{ ...peer, alias: 'Same-2' },
	]);
	expect(
		JSON.parse((await invite.run({ room }, signal)).text).candidates,
	).toEqual([]);
	expect(store.select).toHaveBeenCalledExactlyOnceWith(
		self.id,
		undefined,
	);
	expect(host.deliver).not.toHaveBeenCalled();
	expect(store.post).not.toHaveBeenCalled();
});

test('same-name rooms from another coordinator are not reused and retries preserve selection', async () => {
	const { self, peer, rooms, store, create, invite } = recruitment();
	const name = 'release';
	rooms.push({
		id: 'other',
		name,
		coordinator: peer.id,
		members: [peer, self],
	});
	store.select(self.id, 'other');

	for (const created of [true, false]) {
		const result = await create.run({ name }, signal);
		expect(JSON.parse(result.text)).toMatchObject({
			room: 'created',
			coordinator: self.id,
			created,
		});
		expect(store.active(self.id)).toBe('other');
	}

	const result = await invite.run(
		{ room: 'created', member: peer.id, alias: '@all' },
		signal,
	);

	expect(JSON.parse(result.text)).toMatchObject({
		member: peer.id,
		alias: 'all-2',
	});
	expect(store.active(self.id)).toBe('other');
});

test.each(['disconnect', 'removed', 'switch', 'cancel'])(
	'invitation rechecks live identity and membership after discovery: %s',
	async (change) => {
		const { host, store, life, peer, rooms, create, invite } =
			recruitment();

		const { room } = JSON.parse(
			(await create.run({ name: 'release' }, signal)).text,
		);

		host.peers = async () => {
			if (change === 'disconnect') return [];

			if (change === 'removed') rooms[0].members = [];

			if (change === 'switch') host.self = () => peer;

			if (change === 'cancel') life.abort();

			return [peer];
		};

		const result = invite.run({ room, member: peer.id }, signal);

		if (change === 'cancel') await expect(result).rejects.toThrow();
		else expect((await result).is_error).toBe(true);
		expect(store.invite).not.toHaveBeenCalled();
	},
);
