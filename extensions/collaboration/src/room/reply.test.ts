import { expect, test, vi } from 'vite-plus/test';
import { room_presentation, send_room } from '../delivery.ts';
import { plan_tools } from '../plan/tools.ts';
import { store_fixture } from '../store/fixture.ts';
import { room_fixture } from './fixture.ts';

const signal = new AbortController().signal;

test('a long post reaches an online session with its sender and reply route even in another room', async () => {
	const { first, open, room, lead, peer } = store_fixture();
	const { host } = room_fixture();
	first.invite(room.id, peer);
	const receiver = { ...host, self: () => peer, store: open() };
	const other = receiver.store.create('another', peer);

	const reply = plan_tools(receiver).find(
		(tool) => tool.name === 'room_reply',
	)!;

	const sender = {
		...host,
		self: () => lead,
		store: first,
		peers: async () => [peer],
	};

	let notice: ReturnType<typeof room_presentation>;
	let text = '';
	vi.mocked(sender.deliver).mockImplementation(async (_, body) => {
		text = body;
		notice = room_presentation(receiver, {
			from: { ...lead, name: 'Untitled' },
			to: peer.id,
			text,
		});

		return 'Queued';
	});
	const message = 'x'.repeat(2_000);
	await send_room(
		sender,
		first.selection(lead.id).current!,
		{ alias: peer.alias },
		message,
		signal,
	);
	expect(text).not.toContain(message);
	const [post] = first.history(room.id);
	expect(
		room_presentation(receiver, { from: peer, to: peer.id, text }),
	).toBeUndefined();
	expect(notice).toEqual({
		sender: '@alex • #release',
		text: message,
		reply: expect.stringContaining('room_reply with post ' + post.id),
	});
	expect(notice?.reply).toContain('room_history');
	expect(
		room_presentation(receiver, { from: lead, to: peer.id, text }),
	).toBeUndefined();

	const result = await reply.run(
		{ post: post.id, text: 'Acknowledged' },
		signal,
	);

	expect(result.is_error).toBeFalsy();
	expect(first.history(room.id)[1]).toMatchObject({
		sender: peer.id,
		reply_to: post.id,
		text: 'Acknowledged',
	});
	expect(first.history(other.id)).toEqual([]);
	expect(first.active(peer.id)).toBe(other.id);
	expect(first.direct_history(peer.id, lead.id)).toEqual([]);
	expect(host.deliver).toHaveBeenCalledTimes(1);
	expect(first.pending(lead.id)).toEqual([]);
	first.remove(room.id, peer.id);
	expect(
		(await reply.run({ post: post.id, text: 'late' }, signal))
			.is_error,
	).toBe(true);
	expect(first.history(room.id)).toHaveLength(2);
});

test('a human writes through either session and addressed replies notify the terminal, not a model', async () => {
	const { first, open, room, lead, peer, human } = store_fixture();
	first.invite(room.id, peer);
	const { host } = room_fixture();
	const request = vi.fn();
	const current = first.selection(lead.id).current!;
	const second = open();

	for (const session of [lead, peer]) {
		await send_room(
			{
				...host,
				store: second,
				self: () => session,
				peers: async () => [lead, peer],
			},
			current,
			{ alias: 'all' },
			'hello',
			signal,
		);
	}

	const posts = first.history(room.id);
	expect(posts.map((p) => p.sender)).toEqual([human.id, human.id]);
	expect(posts.map((p) => p.via)).toEqual([lead.id, peer.id]);
	expect(first.unread(peer.id).size).toBe(0);

	for (const post of posts)
		expect(first.outcomes(post.id).map((r) => r.recipient)).toEqual([
			lead.id,
			peer.id,
		]);
	vi.mocked(host.deliver).mockClear();

	const tools = plan_tools({
		...host,
		request,
		self: () => peer,
		store: second,
	});

	const reply = tools.find((tool) => tool.name === 'room_reply')!;

	const result = await reply.run(
		{ post: posts[0].id, text: 'Your decision?', notify: human.id },
		signal,
	);

	expect(result.is_error).toBeFalsy();
	expect(host.notify).toHaveBeenCalledWith(
		'#release › @peer: Your decision?',
	);
	expect(host.deliver).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
	const answer = first.history(room.id).at(-1)!;
	expect(first.outcomes(answer.id)).toEqual([
		{ recipient: human.id, state: 'delivered' },
	]);
	expect(first.unread(peer.id).get('room:' + room.id)?.count).toBe(1);
});

test('only the invited respondent returns an answer, and shared context stays in the originating room', async () => {
	const { first, open, room, lead, peer, agent } = store_fixture();
	const { host } = room_fixture();
	first.invite(room.id, peer);
	first.invite(room.id, agent);

	const before = first.post(
		room.id,
		lead.id,
		'all',
		'Earlier update',
		[],
	);

	const request = first.post(
		room.id,
		lead.id,
		peer.alias,
		'Check the plan',
		[peer.id],
		{ role: 'assistant', reply_to: before.id },
	);

	const other = first.create('other', lead);
	first.post(other.id, lead.id, 'all', 'Other room text', []);
	const responder = open();

	const tools = (self: typeof peer) =>
		plan_tools({ ...host, self: () => self, store: responder });

	const respond = (self: typeof peer) =>
		tools(self)
			.find((t) => t.name === 'room_reply')!
			.run({ post: request.id, text: 'Checked' }, signal);

	await respond(agent);
	expect(first.pending(lead.id)).toEqual([]);
	const result = await respond(peer);
	expect(result.is_error).toBeFalsy();
	const [answer] = first.pending(lead.id);
	expect(answer).toMatchObject({
		reply_to: request.id,
		sender: peer.id,
	});

	const plan = await tools(lead)
		.find((t) => t.name === 'room_plan')!
		.run({ room: room.id }, signal);

	expect(plan.text).toContain('Checked');
	expect(plan.text).not.toContain('Other room text');
	expect(first.pending(lead.id)).toEqual([answer]);
});

test('teammates can read shared context and a nested thread without switching rooms or draining mail', async () => {
	const { first, open, room, lead, peer } = store_fixture();
	const { host } = room_fixture();
	first.invite(room.id, peer);
	const store = open();
	const other = store.create('another', peer);

	const reader = plan_tools({
		...host,
		self: () => peer,
		store,
	}).find((t) => t.name === 'room_history')!;

	const start = first.post(
		room.id,
		lead.id,
		'peer',
		'Review @api.ts?',
		[peer.id],
	);

	const note = first.post(
		room.id,
		lead.id,
		'all',
		'Build passed',
		[],
	);

	const answer = store.post(
		room.id,
		peer.id,
		'all',
		'Found a mismatch',
		[],
		{ reply_to: start.id },
	);

	const follow = first.post(room.id, lead.id, 'all', 'Fixed', [], {
		reply_to: answer.id,
	});

	first.save_direct(lead.id, peer.id, 'Private');
	const before = store.unread(peer.id);
	const all = await reader.run({ room: room.id }, signal);
	expect(JSON.parse(all.text)).toEqual({
		room: room.id,
		posts: [start, note, answer, follow],
	});
	const thread = await reader.run({ post: answer.id }, signal);
	expect(JSON.parse(thread.text)).toEqual({
		room: room.id,
		posts: [start, answer, follow],
	});
	expect(
		(await reader.run({ room: other.id, post: start.id }, signal))
			.is_error,
	).toBe(true);
	expect(store.active(peer.id)).toBe(other.id);
	expect(store.unread(peer.id)).toEqual(before);
	expect(store.pending(peer.id)).toEqual([start]);
	expect(host.deliver).not.toHaveBeenCalled();
	first.remove(room.id, peer.id);
	expect((await reader.run({ room: room.id }, signal)).is_error).toBe(
		true,
	);
	expect(
		(await reader.run({ post: answer.id }, signal)).is_error,
	).toBe(true);
});

test('ordinary private text and unverified references do not acquire room reply instructions', () => {
	const { first, room, lead, peer, agent } = store_fixture();
	const { host } = room_fixture();
	first.invite(room.id, peer);
	const receiver = { ...host, self: () => peer, store: first };

	const post = first.post(
		room.id,
		lead.id,
		peer.alias,
		'hello',
		[peer.id],
		{ online: new Set([peer.id]) },
	);

	const letter = {
		from: lead,
		to: peer.id,
		text: `Room post ${post.id}\nRead the message with room_history using this post ID.`,
	};

	expect(room_presentation(receiver, letter)?.text).toBe('hello');
	expect(
		room_presentation(receiver, {
			...letter,
			text: '[Room release › @peer] @coordinator: hello',
		}),
	).toBeUndefined();
	expect(
		room_presentation(receiver, {
			...letter,
			text: letter.text + ' private',
		}),
	).toBeUndefined();
	expect(
		room_presentation(receiver, { ...letter, from: agent }),
	).toBeUndefined();
	expect(
		room_presentation(receiver, { ...letter, to: agent.id }),
	).toBeUndefined();
});
