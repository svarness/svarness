import { expect, test, vi } from 'vite-plus/test';
import { receive_pending, send_room } from '../delivery.ts';
import { participant_tools, plan_tools } from '../plan/tools.ts';
import { store_fixture } from '../store/fixture.ts';
import type { RoomHost } from '../types.ts';
import { room_fixture } from './fixture.ts';

function participants() {
	const db = store_fixture();
	const { first, room, lead, agent } = db;
	const { host, life } = room_fixture();

	const worker = {
		...agent,
		owner: agent.id,
		id: 'worker-id',
		alias: 'worker',
	};

	const request = vi.fn<NonNullable<RoomHost['request']>>();

	const root: RoomHost = {
		...host,
		store: first,
		self: () => lead,
		request,
		agents: (parent) =>
			parent === agent.id ? [worker] : parent ? [] : [agent],
		local_ids: () => [agent.id, worker.id],
		peers: async () => [],
	};

	const tools = (id: string) =>
		participant_tools(
			() => root,
			() => id,
		);

	const signal = life.signal;

	const run = (
		id: string,
		name: string,
		args: Record<string, string>,
	) =>
		tools(id)
			.find((tool) => tool.name === name)!
			.run(args, signal);

	return { ...db, worker, root, request, run, signal, life, room };
}

test('a delegated answer reaches the coordinator once, without another user turn or a reply loop', async () => {
	const { first, room, lead, agent, root, request, signal, open } =
		participants();

	first.invite(room.id, agent);
	first.save_direct(lead.id, agent.id, 'private note');
	const current = first.selection(lead.id).current!;

	const reply = plan_tools(root).find(
		(tool) => tool.name === 'room_reply',
	)!;

	await send_room(
		root,
		current,
		{ alias: lead.alias },
		'Review the release',
		signal,
	);
	const [question] = first.history(room.id);
	await receive_pending(root);
	expect(request).toHaveBeenCalledOnce();
	const [, listening] = request.mock.calls[0];
	expect(listening.input()).toContain('Review the release');
	expect(listening.display?.body).toBe('Review the release');
	listening.reply('(quiet)');
	request.mockClear();

	const ask = await reply.run(
		{
			post: question.id,
			text: 'Check compatibility',
			notify: agent.id,
		},
		signal,
	);

	expect(ask.is_error).toBeFalsy();
	const [, turn] = request.mock.calls[0];
	first.post(
		room.id,
		lead.id,
		'all',
		'New release notes available',
		[],
	);
	const input = turn.input();
	expect(input).toContain('New release notes available');
	expect(input).toContain('Review the release');
	expect(input).toContain('Check compatibility');
	expect(turn.display).toEqual({
		sender: '@' + lead.alias + ' • #' + room.name,
		body: 'Check compatibility',
	});
	expect(input).not.toContain('private note');
	turn.receipt('steer');
	turn.reply('No breaking changes');
	const receiver = { ...root, store: open() };
	await Promise.all([
		receive_pending(root),
		receive_pending(receiver),
	]);
	expect(root.deliver).toHaveBeenCalledTimes(2);
	const [recipient, result] = vi.mocked(root.deliver).mock.calls[1];
	expect(recipient.id).toBe(lead.id);
	expect(result).toContain('No breaking changes');
	expect(result).toContain('Check compatibility');
	expect(result).toContain('returned answer');
	const answer = first.history(room.id).at(-1)!;
	await reply.run(
		{ post: answer.id, text: 'Ready to release' },
		signal,
	);
	await receive_pending(root);
	expect(request).toHaveBeenCalledTimes(1);
	expect(first.pending(lead.id)).toEqual([]);
	expect(first.history(room.id)).toHaveLength(5);
});

test('only an invited child can read or reply; its research worker needs its own invitation', async () => {
	const { first, room, lead, agent, worker, root, run, request } =
		participants();

	const post = first.post(room.id, lead.id, 'all', 'Context', []);

	const history = (id: string) =>
		run(id, 'room_history', { room: room.id });

	expect((await history(agent.id)).is_error).toBe(true);
	first.invite(room.id, agent);
	expect(JSON.parse((await history(agent.id)).text).posts).toEqual([
		post,
	]);
	expect((await history(worker.id)).is_error).toBe(true);
	const hidden = first.create('private', lead);
	expect(
		(await run(agent.id, 'room_plan', { room: hidden.id })).is_error,
	).toBe(true);
	const plan = await run(agent.id, 'room_plan', { room: room.id });
	expect(JSON.parse(plan.text).caller).toBe(agent.id);

	const invite = await run(agent.id, 'room_invite', {
		room: room.id,
		member: worker.id,
		alias: 'research',
		responsibility: 'Check API compatibility',
	});

	expect(JSON.parse(invite.text).member).toBe(worker.id);
	const roster = await run(worker.id, 'room_plan', { room: room.id });
	expect(JSON.parse(roster.text).members).toContainEqual(
		expect.objectContaining({
			id: worker.id,
			responsibility: 'Check API compatibility',
		}),
	);

	const question = await run(agent.id, 'room_reply', {
		post: post.id,
		text: 'Check this',
		notify: worker.id,
	});

	expect(question.is_error).toBeFalsy();
	expect(request.mock.calls[0][0]).toBe(worker.id);
	const turn = request.mock.calls[0][1];
	expect(turn.input()).toContain('Check this');
	turn.receipt('steer');
	turn.reply('Checked');
	const [, ask, reply] = first.history(room.id);
	expect(ask).toMatchObject({ sender: agent.id, reply_to: post.id });
	expect(reply).toMatchObject({
		sender: worker.id,
		author: 'research',
		reply_to: ask.id,
		text: 'Checked',
	});
	first.remove(room.id, worker.id);
	expect((await history(worker.id)).is_error).toBe(true);
	expect(first.active(lead.id)).toBe(hidden.id);
	expect(root.deliver).not.toHaveBeenCalled();
});

test('cross-session mentions and broadcasts return once to the originating thread, even after room selection changes', async () => {
	const {
		first,
		room,
		lead,
		agent,
		peer,
		root,
		request,
		run,
		signal,
		open,
	} = participants();

	first.invite(room.id, agent);
	first.invite(room.id, peer);

	const remote = {
		...root,
		store: open(),
		self: () => peer,
		agents: () => [],
		local_ids: () => [],
	};

	for (const alias of [agent.alias, 'all']) {
		await send_room(
			remote,
			first.list(peer.id)[0],
			{ alias },
			'say hi',
			signal,
		);
	}

	const [mention, broadcast] = first.history(room.id);
	const other = first.create('other', lead);
	await receive_pending(root);
	expect(request).toHaveBeenCalledTimes(2);
	const [, one] = request.mock.calls[0];
	expect(one.input()).toContain(mention.id);
	one.receipt('steer');

	const parts = [
		{ type: 'markdown', content: 'Hello' },
		{
			type: 'view',
			name: 'Sky',
			template: '<Text fg={data}>▀</Text>',
			data: '#dd8866',
		},
		{ type: 'markdown', content: 'Goodnight' },
	] as const;

	one.reply('Hi', parts);
	const [, two] = request.mock.calls[1];
	expect(two.input()).toContain(broadcast.id);
	two.receipt('steer');
	await run(agent.id, 'room_reply', {
		post: broadcast.id,
		text: 'Hello',
	});
	two.reply('Already replied');
	await receive_pending(root);
	expect(request).toHaveBeenCalledTimes(2);
	expect(first.history(room.id).slice(2)).toMatchObject([
		{ sender: agent.id, reply_to: mention.id, text: 'Hi' },
		{ sender: agent.id, reply_to: broadcast.id, text: 'Hello' },
	]);
	expect(
		open().history(room.id, { structured: true })[2].parts,
	).toEqual(parts);
	expect(first.history(other.id)).toEqual([]);
	expect(first.pending(peer.id)).toEqual([]);
});

test('removal cancels queued requests and prevents late public replies', async () => {
	const { first, room, agent, root, request, signal } =
		participants();

	first.invite(room.id, agent);
	await send_room(
		root,
		first.list(agent.id)[0],
		{ alias: agent.alias },
		'hi',
		signal,
	);
	const [, turn] = request.mock.calls[0];
	expect(turn.input()).toContain('hi');
	first.remove(room.id, agent.id);
	expect(turn.input()).toBeUndefined();
	turn.reply('late');
	expect(first.history(room.id)).toHaveLength(1);
});
