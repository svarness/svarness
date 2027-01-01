import { expect, test, vi } from 'vite-plus/test';
import { receive_pending, send_room } from '../delivery.ts';
import { plan_tools } from '../plan/tools.ts';
import { store_fixture } from '../store/fixture.ts';
import type { ListenClassifier, RoomHost } from '../types.ts';
import { room_fixture } from './fixture.ts';
import { post_quiet } from './manager.ts';

function team() {
	const db = store_fixture();
	const { first, open, room, lead, peer, agent } = db;
	const { host, life } = room_fixture();
	const request = vi.fn<NonNullable<RoomHost['request']>>();
	first.invite(room.id, peer);
	first.invite(room.id, agent);
	const store = open();

	const root: RoomHost = {
		...host,
		store,
		self: () => lead,
		agents: () => [agent],
		peers: async () => [peer],
		request,
	};

	const remote: RoomHost = {
		...host,
		store: first,
		self: () => peer,
		peers: async () => [lead],
	};

	const read = () =>
		first.list(lead.id).find((r) => r.id === room.id)!;

	const send = (text: string, alias = lead.alias) =>
		send_room(remote, read(), { alias }, text, life.signal);

	const tools = (h: RoomHost, name: string) =>
		plan_tools(h).find((t) => t.name === name)!;

	return {
		...db,
		root,
		remote,
		request,
		read,
		send,
		tools,
		life,
		signal: life.signal,
	};
}

test('read-along is per room; quiet posts, direct recipients and human notices never create extra turns', async () => {
	const {
		first,
		root,
		room,
		agent,
		lead,
		human,
		send,
		read,
		request,
		open,
	} = team();

	expect(room.listening).toBe(true);
	first.listen(room.id, false);
	await send('while listening is off');
	expect(first.waiting(agent.id)).toEqual([]);
	first.responsibility(room.id, agent.id, 'Client SDK compatibility');
	const other = first.create('other', lead);
	first.invite(other.id, agent);
	expect(
		open()
			.list(agent.id)
			.map((r) => !!r.listening),
	).toEqual([false, true]);
	first.listen(room.id, true);
	post_quiet(root, read(), 'quiet note');
	await send('user notice', human.alias);
	await send('everyone', 'all');
	expect(first.waiting(agent.id)).toEqual([]);
	expect(first.waiting(lead.id)).toEqual([]);
	expect(first.waiting(human.id)).toEqual([]);
	await receive_pending(root);
	expect(request).toHaveBeenCalledTimes(1);
	expect(request.mock.calls[0][1].input()).toContain(
		'Shared room request',
	);
});

test('an unaddressed agent sees a teammate’s ask and flags a cross-task impact once, without starting another round', async () => {
	const {
		first,
		root,
		room,
		lead,
		peer,
		agent,
		request,
		tools,
		signal,
		send,
		remote,
		open,
	} = team();

	first.listen(room.id, false);
	first.responsibility(room.id, agent.id, 'Maintain SDK');

	const assigned = await tools(root, 'room_assign').run(
		{ room: room.id, owner: agent.id, task: 'Generate client types' },
		signal,
	);

	expect(assigned.is_error).toBeFalsy();
	request.mockClear();
	await send('Check the release');
	const question = first.history(room.id).at(-1)!;
	first.listen(room.id, true);

	const ask = await tools(root, 'room_reply').run(
		{
			post: question.id,
			text: 'Change the API payload?',
			notify: peer.id,
		},
		signal,
	);

	expect(ask.is_error).toBeFalsy();
	const post = first.history(room.id).at(-1)!;
	expect(first.waiting(lead.id)).toEqual([]);
	expect(first.waiting(peer.id)).toEqual([]);
	expect(first.waiting(agent.id)).toEqual([post.id]);
	await Promise.all([
		receive_pending(root),
		receive_pending({ ...root, store: open() }),
	]);
	expect(request).toHaveBeenCalledTimes(1);
	const [listener, turn] = request.mock.calls[0];
	expect(listener).toBe(agent.id);
	const input = turn.input();

	for (const part of [
		'Maintain SDK',
		'Generate client types',
		'Change the API payload?',
		'Check the release',
		'(quiet)',
	])
		expect(input).toContain(part);
	turn.reply('The SDK needs a new decoder.');
	turn.reply('Duplicate');
	expect(
		first.history(room.id).filter((p) => p.reply_to === post.id),
	).toMatchObject([
		{ sender: agent.id, text: 'The SDK needs a new decoder.' },
	]);
	expect(first.pending(lead.id)).toEqual([]);
	await tools(remote, 'room_reply').run(
		{ post: post.id, text: 'Agreed' },
		signal,
	);
	await receive_pending(root);
	expect(request).toHaveBeenCalledTimes(1);
	expect(first.waiting(peer.id)).toEqual([]);
});

test('a session can listen without a ping, see shared decisions and reported files, and stay silent', async () => {
	const {
		first,
		root,
		remote,
		lead,
		peer,
		room,
		agent,
		tools,
		signal,
		request,
	} = team();

	first.responsibility(room.id, peer.id, 'Check the schema');
	first.save_direct(lead.id, peer.id, 'private draft');

	const task = await tools(root, 'room_assign').run(
		{ room: room.id, owner: agent.id, task: 'Update schema' },
		signal,
	);

	const { task: id, version } = JSON.parse(task.text);

	const report = await tools(
		{ ...root, self: () => agent },
		'room_report',
	).run(
		{
			room: room.id,
			task: id,
			version,
			status: 'progress',
			summary: 'Changed schema',
			files: ['src/schema.ts'],
		},
		signal,
	);

	expect(report.is_error).toBeFalsy();
	await tools(root, 'room_update').run(
		{
			room: room.id,
			kind: 'goal',
			text: 'Keep old clients compatible',
		},
		signal,
	);
	vi.mocked(remote.deliver).mockClear();
	await receive_pending(remote);

	const prompts = vi
		.mocked(remote.deliver)
		.mock.calls.map(([, input]) => input);

	expect(prompts).toHaveLength(3);
	expect(prompts[0]).toContain('Update schema');
	expect(prompts[1]).toContain('src/schema.ts');
	expect(prompts[2]).toContain('Keep old clients compatible');

	for (const input of prompts) {
		expect(input).toContain('Check the schema');
		expect(input).not.toContain('private draft');
	}

	expect(first.history(room.id)).toHaveLength(3);
	expect(request.mock.calls.every(([id]) => id === agent.id)).toBe(
		true,
	);
});

test('inline room mentions bypass classification without making listeners direct recipients', async () => {
	const { root, agent, send, request } = team();
	const classify = vi.fn<ListenClassifier>().mockResolvedValue({
		about_member: { type: 'bool', probability: 0.1 },
	});
	root.classify = classify;

	await send(`Check with @${agent.alias}, please`);
	await send('Any concerns from @all?');
	await receive_pending(root);

	expect(classify).not.toHaveBeenCalled();
	await send('Document `@all` for @api-docs');
	await receive_pending(root);
	expect(classify).toHaveBeenCalledOnce();
	expect(request).toHaveBeenCalledTimes(2);
	for (const [, turn] of request.mock.calls)
		expect(turn.input()).toContain('Listening in shared room');
});

test('only a clear negative skips a listening turn; missing, uncertain and failed classification fall back to quiet-capable reads', async () => {
	const { first, root, request, room, agent, send, peer, lead } =
		team();

	first.responsibility(room.id, agent.id, 'UI tests');

	const classify = vi
		.fn<ListenClassifier>()
		.mockResolvedValueOnce({
			about_member: { type: 'bool', probability: 0.1 },
		})
		.mockResolvedValueOnce({
			about_member: { type: 'bool', probability: 0.3 },
		})
		.mockRejectedValueOnce(new Error('unavailable'))
		.mockResolvedValueOnce(undefined);

	root.classify = classify;

	for (const text of [
		'unrelated',
		'uncertain',
		'error',
		'unconfigured',
	])
		await send(text);
	await receive_pending(root);
	expect(classify).toHaveBeenCalledTimes(4);
	expect(classify.mock.calls[0][0].state).toMatchObject({
		member: { responsibility: 'UI tests' },
		addressed: [{ alias: lead.alias }],
		message: { content: 'unrelated' },
	});
	expect(request).toHaveBeenCalledTimes(3);

	for (const [, turn] of request.mock.calls)
		turn.reply('Exactly (quiet)');
	expect(first.history(room.id)).toHaveLength(4);
	expect(first.waiting(peer.id)).toHaveLength(4);
});

test('an untagged session contributes to a human post without notifying the room again', async () => {
	const {
		first,
		remote,
		root,
		request,
		room,
		peer,
		tools,
		send,
		signal,
	} = team();

	await send('Does this affect the client?');
	const [post] = first.history(room.id);
	vi.mocked(remote.deliver).mockClear();
	await receive_pending(remote);
	const [[listener, prompt]] = vi.mocked(remote.deliver).mock.calls;
	expect(listener.id).toBe(peer.id);
	expect(prompt).toContain('room_reply with post ' + post.id);

	const reply = await tools(remote, 'room_reply').run(
		{ post: post.id, text: 'The client needs a new decoder.' },
		signal,
	);

	expect(reply.is_error).toBeFalsy();
	await receive_pending(root);
	await receive_pending(remote);
	expect(first.history(room.id)[1]).toMatchObject({
		sender: peer.id,
		reply_to: post.id,
	});
	expect(request).toHaveBeenCalledTimes(1);
	expect(remote.deliver).toHaveBeenCalledTimes(1);
});

test('a cancelled classifier leaves the read for the next connection and never calls a stopped agent', async () => {
	const { first, root, request, room, agent, send, life } = team();
	root.classify = () => new Promise(() => {});
	await send('Does this affect your work?');
	const pending = receive_pending(root);
	life.abort();
	await pending;
	expect(first.waiting(agent.id)).toHaveLength(1);
	expect(request).not.toHaveBeenCalled();
	const next = new AbortController();
	await receive_pending({
		...root,
		lifetime: () => next.signal,
		classify: undefined,
	});
	expect(request).toHaveBeenCalledOnce();
	first.listen(room.id, false);
	const turn = request.mock.calls[0][1];
	expect(turn.input()).toBeUndefined();
	turn.reply('late');
	expect(first.history(room.id)).toHaveLength(1);
});

test('disabling a room or removing a listener while classification is pending cancels their read', async () => {
	const { first, root, room, agent, send, request } = team();

	for (const remove of [false, true]) {
		const done = Promise.withResolvers<undefined>();
		root.classify = () => done.promise;
		await send('check this');
		const pending = receive_pending(root);

		if (remove) first.remove(room.id, agent.id);
		else first.listen(room.id, false);
		first.listen(room.id, true);
		done.resolve(undefined);
		await pending;
		expect(request).not.toHaveBeenCalled();
	}
});
