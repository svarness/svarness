import { fork } from 'node:child_process';
import { once } from 'node:events';
import {
	mkdtempDisposableSync,
	readdirSync,
	readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ExtensionEvents } from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { receive_pending, send_room } from './delivery.ts';
import { connect_rooms } from './handoff.ts';
import register_collaboration from './index.ts';
import {
	room_messaging,
	type MessagingApi,
	type RoomSession,
} from './messaging.ts';
import { room_fixture } from './room/fixture.ts';
import type { RoomMessaging, RoomSnapshot } from './types.ts';

function messaging_api(
	provided: MessagingApi['provided'],
	session: Pick<RoomSession, 'id' | 'enqueue'> & Partial<RoomSession>,
): MessagingApi {
	return {
		provided,
		notify: vi.fn(),
		session: () => ({
			title: vi.fn(),
			rename: vi.fn(),
			redact: String,
			legacy: vi.fn(),
			record_delivery: vi.fn(),
			history: () => [],
			...session,
		}),
	};
}

function migration() {
	const dir = mkdtempDisposableSync(
		join(tmpdir(), 'collaboration-import-'),
	);

	onTestFinished(() => dir.remove());
	const { host, room } = room_fixture();
	const [lead, peer] = room.members;

	const post = {
		id: 'old',
		room: room.id,
		sender: 'removed',
		author: 'former',
		target: 'all',
		text: 'test-secret',
		time: 2,
	};

	const snapshot: RoomSnapshot = {
		format: 1,
		source: 'first',
		rooms: [room],
		selections: [{ session: lead.id, room: room.id }],
		posts: [
			post,
			{
				...post,
				id: 'goal',
				time: 1,
				reply_to: post.id,
				text: 'ship',
				metadata: { kind: 'goal', depends: [] },
			},
		],
		deliveries: [
			{ post: post.id, recipient: lead.id, state: 'pending' },
			{ post: post.id, recipient: peer.id, state: 'claimed' },
			{ post: post.id, recipient: 'away', state: 'queued' },
			{ post: post.id, recipient: 'gone', state: 'failed' },
			{ post: 'goal', recipient: lead.id, state: 'delivered' },
		],
	};

	const handoff = vi.fn((_destination: string) =>
		structuredClone(snapshot),
	);

	const redact = vi.fn((text: string) =>
		text.replaceAll('test-secret', '***'),
	);

	const messaging: RoomMessaging = {
		...host,
		handoff,
		redact,
	};

	function connect() {
		const rooms = connect_rooms(dir.path, messaging);
		onTestFinished(rooms.close);

		return rooms;
	}

	return {
		connect,
		handoff,
		redact,
		snapshot,
		dir,
		lead,
		peer,
		room,
		host,
		messaging,
		post,
	};
}

test('the same profile joins existing and new rooms once across restarts', () => {
	const { connect, room, lead, peer } = migration();
	const initial = connect();
	const created = initial.host.store.create('new room', lead);
	const person = created.members.find((m) => m.kind === 'human')!;
	expect(person.id).not.toBe(lead.id);
	initial.close();
	const next = connect().host.store;
	const existing = next.list(peer.id).find((r) => r.id === room.id)!;
	expect(
		existing.members
			.filter((m) => m.kind === 'human')
			.map((m) => m.id),
	).toEqual([person.id]);
	expect(next.list(lead.id).find((r) => r.id === created.id)).toEqual(
		created,
	);
});

function room_database(path: string) {
	const folder = join(path, 'collaboration');

	const file = readdirSync(folder).find(
		(name) => name.startsWith('rooms-') && name.endsWith('.db'),
	)!;

	return new DatabaseSync(join(folder, file));
}

test.each([
	{ problem: 'missing data', fields: {} },
	{
		problem: 'invalid error metadata',
		fields: { data: {}, error: 42 },
	},
])(
	'a saved view with $problem falls back to the post text',
	({ fields }) => {
		const { connect, dir, room, post } = migration();
		const { store } = connect().host;
		using db = room_database(dir.path);
		db.prepare(
			'INSERT INTO room_post_parts (post, parts_json) VALUES (?, ?)',
		).run(
			post.id,
			JSON.stringify([
				{
					type: 'view',
					name: 'Status',
					template: '<Text />',
					...fields,
				},
			]),
		);
		expect(store.history(room.id, { structured: true })).toEqual(
			store.history(room.id),
		);
	},
);

test('upgrade recovers only local package claims and leaves host claims for reconciliation', () => {
	const { connect, dir, room, lead, peer, post } = migration();
	const first = connect();
	const recipients = [lead.id, peer.id];
	const original = first.host.store.outcomes(post.id);

	const draft = first.host.store.post(
		room.id,
		lead.id,
		'all',
		'news',
		recipients,
		{
			online: new Set(recipients),
		},
	);

	first.close();
	using db = room_database(dir.path);
	db.exec('ALTER TABLE room_deliveries DROP COLUMN claim_pid');
	const { store } = connect().host;
	store.recover(peer.id);
	expect(store.pending(peer.id)).toEqual([draft]);
	expect(store.outcomes(draft.id)).toEqual([
		{ recipient: lead.id, state: 'claimed' },
		{ recipient: peer.id, state: 'pending' },
	]);
	expect(store.outcomes(post.id)).toEqual(original);
});

test('the upgrade enables existing rooms once and never replays old messages', () => {
	const { connect, dir, lead, room } = migration();
	const first = connect();
	first.close();
	using db = room_database(dir.path);
	db.exec(
		'DROP TRIGGER listen_on_create; DELETE FROM room_listening',
	);
	const upgraded = connect().host.store;
	expect(upgraded.selection(lead.id).current?.listening).toBe(true);
	expect(upgraded.waiting(lead.id)).toEqual([]);
	upgraded.listen(room.id, false);
	expect(
		connect().host.store.selection(lead.id).current?.listening,
	).toBeFalsy();
});

test('upgrading a room recognizes old passive replies without relabelling typed replies', () => {
	const { connect, dir, lead, peer, room } = migration();
	const first = connect();
	const { store } = first.host;

	const question = store.post(room.id, lead.id, 'all', 'Hi', [
		lead.id,
	]);

	const options = { reply_to: question.id };
	store.post(room.id, lead.id, 'all', 'Hello!', [], options);
	store.post(
		room.id,
		lead.id,
		peer.alias,
		'Thanks',
		[peer.id],
		options,
	);
	first.close();

	using db = room_database(dir.path);
	db.exec('ALTER TABLE room_posts DROP COLUMN role');

	const reopened = connect().host.store;
	const posts = reopened.history(room.id).slice(-3);
	expect(posts.map((post) => post.role)).toEqual([
		undefined,
		'assistant',
		undefined,
	]);

	const next = reopened.post(
		room.id,
		lead.id,
		peer.alias,
		'Hi again',
		[peer.id],
		{ ...options, role: 'assistant' },
	);

	expect(reopened.lookup(lead.id, next.id)?.role).toBe('assistant');
});

test('a failed import rolls back and retry keeps the destination, order, masks and plan version', () => {
	const {
		connect,
		handoff,
		redact,
		snapshot,
		dir,
		lead,
		room,
		post,
	} = migration();

	redact
		.mockImplementationOnce(() => '***')
		.mockImplementationOnce(() => {
			throw new Error('interrupted');
		});
	expect(connect).toThrow('interrupted');
	const first = connect();
	const { store } = first.host;
	const current = store.selection(lead.id).current!;
	expect(current).toEqual({
		...room,
		listening: true,
		members: [
			...room.members,
			expect.objectContaining({ kind: 'human' }),
		],
	});
	expect(store.history(room.id)).toEqual([
		{ ...post, text: '***' },
		snapshot.posts[1],
	]);
	expect(store.outcomes(post.id).map((d) => d.state)).toEqual([
		'pending',
		'claimed',
		'queued',
		'failed',
	]);
	expect(store.outcomes('goal')[0].state).toBe('delivered');
	const change = { kind: 'goal' as const, depends: [] };
	expect(() =>
		store.post(room.id, lead.id, 'goal', 'stale', [], {
			update: { change },
		}),
	).toThrow('shared data changed');

	const update = store.post(
		room.id,
		lead.id,
		'goal',
		'test-secret',
		[],
		{
			update: { base: 'goal', change },
		},
	);

	expect(update.text).toBe('***');
	store.select(lead.id, undefined);
	first.close();
	const resumed = connect().host.store;
	expect(resumed.active(lead.id)).toBeUndefined();
	expect(resumed.history(room.id).at(-1)).toEqual(update);
	expect(new Set(handoff.mock.calls.map(([id]) => id)).size).toBe(1);
	const folder = join(dir.path, 'collaboration');

	for (const file of readdirSync(folder))
		expect(
			readFileSync(join(folder, file)).includes('test-secret'),
		).toBe(false);
});

test('independent connections consume once and only reconcile outstanding legacy claims', async () => {
	const { connect, handoff, snapshot, lead, peer, host, post } =
		migration();

	const session = connect();
	const first = session.host;
	const second = connect().host;
	await Promise.all([
		receive_pending(first),
		receive_pending(second),
	]);
	expect(host.deliver).toHaveBeenCalledTimes(1);
	const receipt = vi.mocked(host.deliver).mock.calls[0][3]!;
	session.close();
	receipt('inbox');
	expect(second.store.outcomes(post.id)[0].state).toBe('delivered');
	expect(second.store.claim(peer.id, post.id)).toBe(false);
	const before = second.store.revision();
	snapshot.deliveries[1].state = 'pending';
	expect(second.store.revision()).not.toBe(before);
	expect(second.store.claim(peer.id, post.id)).toBe(true);
	const restarted = connect().host.store;
	expect(restarted.claim(peer.id, post.id)).toBe(false);
	expect(restarted.pending(lead.id)).toEqual([]);
	handoff.mockClear();
	restarted.revision();
	expect(handoff).not.toHaveBeenCalled();
});

test('sources with identical keys stay isolated and deleted history is never imported again', () => {
	const { connect, snapshot, room, lead } = migration();
	const first = connect();
	first.host.store.delete(room.id);
	first.close();
	snapshot.source = 'second';
	expect(connect().host.store.list(lead.id)).toMatchObject([
		{ id: room.id, name: room.name },
	]);
	snapshot.source = 'first';
	expect(connect().host.store.list(lead.id)).toEqual([]);
});

test('an interrupted handoff fails the connection', () => {
	const { dir, host, handoff } = migration();
	handoff.mockImplementation(() => {
		throw new Error('different destination');
	});
	expect(() =>
		connect_rooms(dir.path, { ...host, handoff, redact: String }),
	).toThrow('different destination');
});

test('the listener uses its own session classifier and only queues a turn for relevant shared work', async () => {
	const { dir, connect, room, lead, peer, messaging, snapshot } =
		migration();

	snapshot.deliveries = [];
	const sender = connect().host;
	expect(sender.store.selection(lead.id).current?.listening).toBe(
		true,
	);
	sender.store.responsibility(room.id, peer.id, 'API owner');
	const enqueue = vi.fn();

	const classify = vi
		.fn()
		.mockResolvedValueOnce({
			about_member: { type: 'bool', probability: 0.05 },
		})
		.mockResolvedValueOnce({
			about_member: { type: 'bool', probability: 0.95 },
		});

	const transport = room_messaging(
		messaging_api(
			() => [{ ...messaging, self: () => peer, send: vi.fn() }],
			{
				id: () => peer.id,
				enqueue,
				classify,
				redact: messaging.redact,
				legacy: (_key, dest) => messaging.handoff(dest),
			},
		),
		messaging.lifetime(),
	)!;

	const listener = connect_rooms(dir.path, transport);
	onTestFinished(listener.close);

	for (const message of ['Update CSS', 'Change API response']) {
		await send_room(
			sender,
			room,
			{ alias: lead.alias },
			message,
			messaging.lifetime(),
		);
		await receive_pending(listener.host);
	}

	expect(classify).toHaveBeenCalledTimes(2);
	expect(classify.mock.calls[1][0].state.member.responsibility).toBe(
		'API owner',
	);
	expect(enqueue).toHaveBeenCalledOnce();
	const [[prompt, , display]] = enqueue.mock.calls;
	expect(display.body).toBe('Change API response');
	expect(display.sender).toContain('#' + room.name);
	expect(prompt).toContain('Change API response');
	expect(prompt).not.toContain('Update CSS');
});

test('a local room post delivers the author and body separately from model instructions', async () => {
	const { host, room, life, store } = room_fixture();
	const [lead] = room.members;
	const enqueue = vi.fn();

	const transport = room_messaging(
		messaging_api(() => [{ ...host, send: vi.fn() }], {
			id: () => lead.id,
			enqueue,
		}),
		life.signal,
	)!;

	await send_room(
		{ ...host, deliver: transport.deliver },
		room,
		{ alias: lead.alias },
		'Testing again',
		life.signal,
	);
	expect(enqueue).toHaveBeenCalledExactlyOnceWith(
		expect.stringContaining('Shared room message.'),
		expect.any(Function),
		{ sender: '@lead • #release', body: 'Testing again' },
	);
	const [prompt, receipt] = enqueue.mock.calls[0];
	expect(prompt).toContain(
		'[Room release › @lead] @lead: Testing again',
	);
	receipt('steer');
	expect(store.settle).toHaveBeenCalledWith(
		lead.id,
		'1',
		'delivered',
	);
});

test('local deliveries use the session queue; peers and workers use Agents', async () => {
	const { host, room, life } = room_fixture();
	const [lead, peer] = room.members;
	const send = vi.fn(async () => 'Sent');
	const enqueue = vi.fn();

	const session = {
		id: () => lead.id,
		enqueue,
		redact: (text: string) =>
			text.replace('private-value', '[masked]'),
	};

	const api = messaging_api(
		() => [
			null,
			{ ...host, send: 'not a function' },
			{ ...host, send, agents: () => [peer] },
		],
		session,
	);

	const transport = room_messaging(api, life.signal)!;

	expect(transport.redact('key: private-value')).toBe(
		'key: [masked]',
	);
	const receipt = vi.fn();
	await transport.deliver(lead, 'local', life.signal, receipt);
	expect(enqueue).toHaveBeenCalledWith('local', receipt, undefined);
	const [worker] = transport.agents();
	expect(worker).toMatchObject({
		id: peer.id,
		owner: lead.id,
		kind: 'agent',
	});
	await transport.deliver(worker, 'remote', life.signal);
	expect(send).toHaveBeenCalledWith(peer.id, 'remote', life.signal);
	life.abort();
	await expect(
		transport.deliver(peer, 'late', new AbortController().signal),
	).rejects.toThrow();
	expect(send).toHaveBeenCalledTimes(1);
});

function room_session() {
	const { dir, messaging, snapshot, lead } = migration();
	Object.assign(snapshot, {
		rooms: [],
		selections: [],
		posts: [],
		deliveries: [],
	});
	const enqueue = vi.fn();

	function load() {
		const handlers: Partial<ExtensionEvents> = {};
		const title = vi.fn();

		register_collaboration({
			...messaging_api(
				(key) =>
					key === 'agents.messaging'
						? [{ ...messaging, send: vi.fn() }]
						: [],
				{
					redact: messaging.redact,
					id: () => lead.id,
					enqueue,
					title: () => lead.name,
					legacy: (key, destination) => {
						expect(key).toBe('collaboration');

						return messaging.handoff(destination);
					},
				},
			),
			config_dir: dir.path,
			events: { on: vi.fn() },
			provide: vi.fn(),
			register_mentions: () => title,
			register_tool_source: vi.fn(),
			register_command: vi.fn(),
			on(event, handler) {
				handlers[event] = handler;
			},
		});
		void handlers.session_start!({
			id: lead.id,
			workspace: lead.workspace,
			signal: messaging.lifetime(),
			reason: 'resume',
		});

		return { dispose: handlers.dispose!, title };
	}

	return { dir, messaging, lead, load, enqueue };
}

test('a reconnect recovers interrupted session and agent claims without stealing live deliveries', async () => {
	const { dir, messaging, lead, load, enqueue } = room_session();
	const request = vi.fn<NonNullable<RoomMessaging['request']>>();
	messaging.request = request;
	messaging.local_ids = () => ['agent'];
	const writer = connect_rooms(dir.path, messaging);
	onTestFinished(writer.close);
	const { store } = writer.host;
	const room = store.create('work', lead);
	store.invite(room.id, {
		...lead,
		kind: 'agent',
		id: 'agent',
		alias: 'api',
		owner: lead.id,
	});

	const pending = store.post(room.id, lead.id, 'api', 'agent task', [
		'agent',
	]);

	using child = fork(
		new URL('./test/claimant.ts', import.meta.url),
		[dir.path, room.id, lead.id, pending.id],
		{ execArgv: [] },
	);

	const exited = once(child, 'exit');

	const [ready] = await Promise.race([
		once(child, 'message'),
		exited,
	]);

	expect(ready).toBe('ready');
	const live = load();
	await new Promise((done) => setImmediate(done));
	live.dispose();
	expect(enqueue).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
	child.kill('SIGKILL');
	await exited;

	// Both connections try to take the same deliveries before either confirms.
	const resumed = load();
	onTestFinished(resumed.dispose);
	const other = load();
	onTestFinished(other.dispose);
	await new Promise((done) => setImmediate(done));
	expect(request).toHaveBeenCalledOnce();
	expect(request.mock.calls[0][1].input()).toContain('agent task');
	expect(enqueue).toHaveBeenCalledOnce();
	expect(enqueue.mock.calls[0][0]).toContain('session note');
	request.mock.calls[0][1].receipt('steer');
	enqueue.mock.calls[0][1]('inbox');

	for (const post of store.history(room.id))
		expect(store.outcomes(post.id)[0].state).toBe('delivered');
});

test('provider reload closes the store and resumes fresh rooms without opening legacy storage', () => {
	const { dir, messaging, lead, load } = room_session();
	const initial = load();
	initial.dispose();
	const writer = connect_rooms(dir.path, messaging);
	writer.host.store.create('fresh', lead);
	writer.close();
	const resumed = load();
	expect(resumed.title).toHaveBeenCalledWith('Room: fresh');
	resumed.dispose();
});
