import { expect, test } from 'vite-plus/test';
import { coordinator, everyone } from './db.ts';
import { store_fixture } from './fixture.ts';

test('a human keeps the same ID when an existing alias is taken', () => {
	const { first, lead, human } = store_fixture();

	const other = first.create('collision', {
		...lead,
		alias: human.alias,
	});

	expect(other.members.find((m) => m.id === human.id)?.alias).toBe(
		human.alias + '-2',
	);
});

test('two connections edit the latest roster, not their earlier snapshots', () => {
	const { first, open, room, lead, peer, agent } = store_fixture();
	const second = open();
	const before = second.revision();
	expect(second.list(peer.id)).toEqual([]);
	first.invite(room.id, peer);
	expect(second.revision()).not.toBe(before);
	const [snapshot] = second.list(peer.id);
	first.rename(room.id, 'ship');
	const local = second.revision();
	second.invite(snapshot.id, agent);
	expect(second.revision()).not.toBe(local);
	expect(() =>
		first.invite(room.id, { ...peer, id: 'other' }),
	).toThrow();
	expect(() =>
		second.invite(room.id, { ...agent, alias: 'new' }),
	).toThrow();
	expect(first.list(agent.id)).toEqual([
		{
			...room,
			name: 'ship',
			members: [...room.members, peer, agent],
		},
	]);
	expect(second.list(lead.id)).toEqual(first.list(agent.id));
});

test('equal room and participant names keep distinct identities and selections after reopen', () => {
	const { first, open, room, lead, peer } = store_fixture();

	const other = first.create(room.name, {
		...peer,
		alias: coordinator,
	});

	expect(other.id).not.toBe(room.id);
	expect(first.list(peer.id)).toEqual([other]);
	expect(() => first.select(peer.id, room.id)).toThrow();
	first.invite(room.id, peer);
	first.close();

	const reopened = open();
	const shared = { ...room, members: [...room.members, peer] };
	expect(reopened.selection(peer.id)).toEqual({
		rooms: [shared, other],
		current: other,
	});
	expect(reopened.active(lead.id)).toBe(room.id);
	reopened.select(peer.id, room.id);
	reopened.select(lead.id, undefined);
	expect(reopened.selection(lead.id)).toEqual({
		rooms: [shared],
		current: undefined,
	});
	expect(reopened.active(peer.id)).toBe(room.id);
});

test('failed creation, rename and invitations preserve the original room and selection', () => {
	const { first, open, room, lead, peer } = store_fixture();
	const second = open();
	const reserved = { ...lead, alias: everyone };
	expect(() => first.create('next', reserved)).toThrow('@all');
	const next = second.create('next', lead);
	expect(() => first.create(room.name, lead)).toThrow();
	expect(() => first.rename(next.id, room.name)).toThrow();

	for (const alias of [everyone, coordinator])
		expect(() => first.invite(room.id, { ...peer, alias })).toThrow();
	expect(second.selection(lead.id)).toEqual({
		rooms: [room, next],
		current: next,
	});
});

test('removal revokes only the selected membership; deleting a room clears its coordinator too', () => {
	const { first, open, room, lead, peer } = store_fixture();
	const second = open();
	const other = second.create('other', peer);
	first.invite(room.id, peer);
	second.select(peer.id, room.id);
	expect(() => second.remove(room.id, lead.id)).toThrow();
	first.remove(room.id, peer.id);
	expect(second.selection(peer.id)).toEqual({
		rooms: [other],
		current: undefined,
	});
	expect(() => second.select(peer.id, room.id)).toThrow();
	expect(second.active(lead.id)).toBe(room.id);
	first.delete(room.id);
	expect(second.active(lead.id)).toBeUndefined();
	expect(second.list(lead.id)).toEqual([]);
	expect(second.list(peer.id)).toEqual([other]);
});

test('separate configuration directories have independent rooms for the same session', () => {
	const { first, room, lead } = store_fixture();
	const isolated = store_fixture();
	first.delete(room.id);
	expect(isolated.first.selection(lead.id).current).toEqual(
		isolated.room,
	);
});
