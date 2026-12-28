import type { ViewContext, ViewNode } from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { plan_tools } from './plan/tools.ts';
import { room_fixture } from './room/fixture.ts';
import { store_fixture } from './store/fixture.ts';
import { room_workspace, Workspace } from './workspace.ts';

function flatten(node: ViewNode): ViewNode[] {
	if (node.type === 'section')
		return node.open
			? [node, ...node.children.flatMap(flatten)]
			: [node];

	return 'children' in node ? node.children.flatMap(flatten) : [node];
}

async function workspace(width = 100) {
	const db = store_fixture((text) =>
		text.replaceAll('secret', '[masked]'),
	);

	const { first, room, lead, peer, agent } = db;
	first.invite(room.id, peer);
	const other = first.create('testing', lead);
	first.select(lead.id, room.id);
	const { host, life } = room_fixture();
	host.self = () => lead;
	host.store = first;
	host.peers = async () => [peer];
	host.agents = () => [{ ...agent, status: 'running' }];
	let update!: () => void;

	const spec = room_workspace(new Workspace(host), (listener) => {
		update = () => listener(first.selection(lead.id).current);
		update();

		return () => {};
	});

	let focused: string | undefined;

	const panel = vi.fn<NonNullable<ViewContext['panel']>>(
		async () => undefined,
	);

	const view: ViewContext = {
		composer: undefined,
		panel,
		width,
		height: 24,
		signal: life.signal,
		get focused() {
			return focused;
		},
		focus: (id) => {
			focused = id;
		},
		refresh: vi.fn(),
		close: () => life.abort(),
	};

	const close = spec.mount!(view);
	onTestFinished(() => {
		life.abort();
		close?.();
	});
	await new Promise((resolve) => setImmediate(resolve));
	const nodes = () => flatten(spec.render(view));

	const content = () =>
		nodes()
			.flatMap((n) =>
				n.type === 'text' || n.type === 'markdown'
					? n.content
					: n.type === 'button' || n.type === 'section'
						? n.label
						: [],
			)
			.join('\n');

	function click(id: string) {
		const action = nodes().find((n) => n.id === id);

		if (action?.type === 'section')
			return action.on_toggle(!action.open);

		if (action?.type !== 'button')
			throw new Error('No button: ' + id);

		return action.on_press();
	}

	function field() {
		const input = nodes().find((n) => n.type === 'composer');

		if (!input) throw new Error('No composer');

		return input;
	}

	const key = (name: string, ctrl = false) =>
		spec.on_key!(
			{ kind: 'press', name, ctrl, shift: false, meta: false },
			view,
		);

	async function pick(text: string, caret = text.length) {
		await field().on_input!(text);
		const input = field();
		const match = input.get_completions!(text, caret)!;
		const id = match.options[0].id;

		const value =
			text.slice(0, match.start) +
			id +
			text.slice(match.end ?? caret);

		match.on_complete!(id);
		await input.on_input!(value);

		return { value, caret: match.start + id.length };
	}

	async function send(text: string) {
		await field().on_input!(text);
		await field().on_submit!(text, []);
	}

	return {
		...db,
		host,
		other,
		update,
		view,
		panel,
		spec,
		nodes,
		click,
		field,
		content,
		key,
		pick,
		send,
	};
}

test.each([
	[40, ['Tab', '^G', 'Esc']],
	[100, ['Enter', 'Shift+Enter', '^G', 'Esc']],
] as const)(
	'the workspace highlights shortcut keys at %i columns',
	async (width, keys) => {
		const { nodes } = await workspace(width);
		const rendered = nodes();

		const footer = rendered.slice(
			rendered.findIndex((n) => n.type === 'composer') + 1,
		);

		expect(
			footer.flatMap((n) =>
				n.type === 'text' && n.bold ? [n.content] : [],
			),
		).toEqual(keys);
	},
);

test('a session assistant and its user have separate bylines, quotes and message groups', async () => {
	const {
		room,
		first,
		open,
		host,
		lead,
		peer,
		send,
		click,
		field,
		nodes,
		content,
		update,
		view,
	} = await workspace();

	lead.name = 'Greeting';
	update();
	expect(content()).toContain('Alex (you)');
	expect(content()).toContain('Greeting • coordinator');
	await send('@all say hi');
	const [question] = first.history(room.id);
	expect(question).toMatchObject({
		sender: 'human:local',
		author: 'alex',
		via: lead.id,
	});
	const writer = open();

	const reply = plan_tools({ ...host, store: writer }).find(
		(tool) => tool.name === 'room_reply',
	)!;

	await reply.run({ post: question.id, text: 'Hello!' }, view.signal);
	update();

	const bylines = () =>
		nodes().flatMap((node) =>
			node.type === 'text' &&
			(node.content === 'You' || node.content === 'Greeting')
				? [node.content]
				: [],
		);

	expect(bylines()).toEqual(['You', 'Greeting']);
	expect(content()).toContain('┊ You: say hi');
	await send('Thanks');
	expect(bylines()).toEqual(['You', 'Greeting', 'You']);
	const answer = first.history(room.id)[1];
	expect(answer.sender).toBe(lead.id);
	await click('thread:' + answer.id);
	await send('Follow up');
	expect(content()).toContain('┊ Greeting: Hello!');
	expect(bylines().at(-1)).toBe('You');
	await reply.run(
		{ post: question.id, text: 'Hi peer', notify: peer.id },
		view.signal,
	);
	update();
	expect(bylines().at(-1)).toBe('Greeting');
	await click('member:' + lead.id);
	expect(bylines()).toEqual(['Greeting', 'Greeting']);
	expect(field().title).toContain('notify');
	await click('member:' + question.sender);
	expect(bylines()).toEqual(['You', 'You']);
	expect(content()).toContain('Thanks');
	expect(content()).toContain('Follow up');
	expect(field().title).toBe('Ask @coordinator • #release');
});

test('a named view crosses connections with its caption, not the other views or private text', async () => {
	const {
		first,
		room,
		peer,
		lead,
		host,
		open,
		update,
		nodes,
		content,
		click,
		key,
		field,
	} = await workspace();

	const question = first.post(
		room.id,
		lead.id,
		peer.alias,
		'Show the ticket',
		[peer.id],
	);

	const ticket = {
		type: 'view',
		name: 'Ticket',
		template: '<Text>{data.seat}</Text>',
		data: { seat: '7A', note: 'secret' },
	} as const;

	const parts = vi.fn(
		() =>
			[
				{ type: 'markdown', content: 'private text' },
				{ ...ticket, name: 'Private' },
				{ ...ticket, script: 'private source' },
			] as const,
	);

	const writer = open();

	const reply = plan_tools({
		...host,
		store: writer,
		self: () => peer,
		parts,
	}).find((tool) => tool.name === 'room_reply')!;

	const post = (view: string) =>
		reply.run(
			{ post: question.id, text: 'Boarding', view },
			host.lifetime(),
		);

	expect((await post('Missing')).is_error).toBe(true);
	expect((await post('Ticket')).is_error).toBeFalsy();
	expect(parts).toHaveBeenCalledWith(peer.id);
	writer.close();
	update();
	expect(first.history(room.id)).toHaveLength(2);
	expect(first.history(room.id)[1]).not.toHaveProperty('parts');
	expect(content()).toContain('Boarding');
	expect(content()).not.toContain('private text');
	expect(nodes().filter((node) => node.type === 'view')).toEqual([
		{ ...ticket, data: { seat: '7A', note: '[masked]' } },
	]);
	await field().on_input!('unsent');
	await click('expand:' + first.history(room.id)[1].id);
	expect(content()).not.toContain('Show the ticket');
	expect(nodes().some((node) => node.type === 'view')).toBe(true);
	key('escape');
	expect(field().value).toBe('unsent');
});

test('the live channel sends plain messages to the coordinator and respects explicit addresses and threads', async () => {
	const {
		room,
		first,
		peer,
		open,
		content,
		send,
		click,
		key,
		field,
		update,
		host,
	} = await workspace();

	const second = open();
	const post = second.post(room.id, peer.id, 'all', 'Ready?', []);
	update();
	expect(content()).toContain('1 question');
	await send('Ready for @peer');
	expect(host.deliver).toHaveBeenCalledTimes(1);
	const [recipient, input] = vi.mocked(host.deliver).mock.calls[0];
	expect(recipient.id).toBe(room.coordinator);
	expect(input).toContain('Ready for @peer');
	expect(input).toContain('Ready?');
	expect(input).toContain('room_reply');
	expect(input).toContain(peer.id);
	vi.mocked(host.deliver).mockClear();
	const peer_choice = field().get_completions!('@pe', 3)?.options[0];
	expect(peer_choice?.id).toBe('@peer ');
	await send(peer_choice!.id + 'check the release in @src/index.ts');
	expect(first.history(room.id).at(-1)?.text).toBe(
		'check the release in @src/index.ts',
	);
	expect(host.deliver).toHaveBeenCalledTimes(1);
	expect(vi.mocked(host.deliver).mock.calls[0][0].id).toBe(peer.id);
	await click('member:' + peer.id);
	expect(content()).toContain('Ready?');
	expect(content()).not.toContain('check the release');
	await click('thread:' + post.id);
	expect(field().title).toBe('Shared: reply to @peer');
	await send('Yes');
	expect(first.history(room.id).at(-1)).toMatchObject({
		reply_to: post.id,
		target: 'peer',
		text: 'Yes',
	});
	key('escape');
	key('escape');
	expect(content()).not.toContain('1 question');
	await send('@all shipping');
	expect(
		first
			.outcomes(first.history(room.id).at(-1)!.id)
			.map((o) => o.recipient),
	).toEqual([room.coordinator, peer.id]);
});

test('a plain post from a guest session waits for the room creator, not the local assistant', async () => {
	const { first, lead, peer, host, send, field, update } =
		await workspace();

	const remote = first.create('remote', {
		...peer,
		alias: 'organizer',
	});

	first.invite(remote.id, { ...lead, alias: 'guest' });
	first.select(lead.id, remote.id);
	host.peers = async () => [];
	update();
	expect(field().title).toBe('Ask @organizer • #remote');
	await send('Can we review this?');
	expect(host.deliver).not.toHaveBeenCalled();
	expect(first.pending(lead.id)).toEqual([]);
	expect(first.pending(peer.id)).toMatchObject([
		{
			room: remote.id,
			text: 'Can we review this?',
			target: 'organizer',
		},
	]);
});

test('leading members take precedence and file references stay in the message', async () => {
	const { field, first, room, host, send, lead } = await workspace();
	lead.workspace = import.meta.dirname;
	const input = field();
	expect(input.get_completions!('  @pe check this', 5)).toMatchObject(
		{
			start: 2,
			end: 6,
			options: [{ id: '@peer ' }],
		},
	);
	expect(
		input.get_completions!('@peer see @src', 14),
	).toBeUndefined();
	expect(input.get_completions!('@src/', 5)).toBeUndefined();
	await send('@workspace.ts changed');
	expect(first.history(room.id).at(-1)?.text).toBe(
		'@workspace.ts changed',
	);
	await send('@"my docs/file.md" changed');
	expect(first.history(room.id).at(-1)?.text).toBe(
		'@"my docs/file.md" changed',
	);
	await send('@typo please review');
	expect(field().value).toBe('@typo please review');
	expect(first.history(room.id)).toHaveLength(2);
	expect(
		vi.mocked(host.deliver).mock.calls.map(([member]) => member.id),
	).toEqual([room.coordinator, room.coordinator]);
});

test('picking a short name after prose addresses the message without losing the draft', async () => {
	const { first, room, peer, field, update, send, host, pick } =
		await workspace();

	const alias = 'collaboration-session-context-transcripts';
	const writer = { ...peer, id: 'transcripts', alias };
	first.invite(room.id, writer);
	host.peers = async () => [peer, writer];
	update();
	const input = field();
	const draft = 'sweet! @transc';
	const choice = input.get_completions!(draft, draft.length)!;
	expect(choice).toMatchObject({
		start: 'sweet! '.length,
		end: draft.length,
		options: [{ label: '@Transcripts', id: '@' + alias + ' ' }],
	});
	const { value: addressed } = await pick(draft);
	expect(field().value).toBe('sweet! @' + alias + ' ');
	expect(field().title).toContain('notify @Transcripts');
	await send(addressed);
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: alias,
		text: 'sweet!',
	});
	expect(
		vi.mocked(host.deliver).mock.calls.map(([to]) => to.id),
	).toEqual([writer.id]);
	const middle = '👋 @pejunk check @src/index.ts';
	const edit = await pick(middle, '👋 @pe'.length);
	expect(edit.value).toBe('👋 @peer check @src/index.ts');
	expect(edit.value.slice(edit.caret)).toBe('check @src/index.ts');
	await field().on_input!('  Hello ' + edit.value);
	expect(field().title).toContain('notify @peer');
	await send(field().value + '!');
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: peer.alias,
		text: 'Hello 👋 check @src/index.ts!',
	});

	for (const text of [
		'email me@peer',
		'read @src/index.ts',
		'@peer see @transc',
		'see @"docs @pe',
	])
		expect(input.get_completions!(text, text.length)).toBeUndefined();
});

test('editing the selected occurrence clears it without routing to incidental names or code', async () => {
	const { field, pick, first, room, send } = await workspace();

	for (const text of [
		'example `see @pe`',
		'```ts\n// @pe\n```',
		'~~~\n@pe\n~~~',
	])
		expect(
			field().get_completions!(text, text.indexOf('@pe') + 3),
		).toBeUndefined();
	await pick('check @pe');
	await send('check @peer and @peer ');
	expect(first.history(room.id).at(-1)?.text).toBe('check and @peer');
	await pick('ask @peer and @pe');
	await field().on_input!('ask @peer and @peer2 ');
	expect(field().title).toContain('Ask @coordinator');
	await send('ask @peer and @peer ');
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: 'coordinator',
		text: 'ask @peer and @peer',
	});
	const { value } = await pick('example @all');
	expect(field().title).toContain('notify @all');
	await field().on_input!('```\n' + value);
	expect(field().title).toContain('Ask @coordinator');
	await send('```\n' + value + '\n```');
	expect(first.history(room.id).at(-1)?.target).toBe('coordinator');
});

test('room drafts and history recall restore the pick, even for identical text', async () => {
	const { field, first, room, other, click, send, pick } =
		await workspace();

	const { value } = await pick('check @pe');
	await send(value);
	await send(value);
	expect(first.history(room.id).map((post) => post.target)).toEqual([
		'peer',
		'coordinator',
	]);
	const original = await pick('ship @all');
	await click('room:' + other.id);
	expect(field().title).not.toContain('notify');
	await click('room:' + room.id);
	expect(field().title).toContain('notify @all');

	const recall = async (index?: number, draft = original.value) => {
		const input = field();
		input.on_recall!(index);
		await input.on_input!(
			index === undefined ? draft : input.history![index],
		);
	};

	await recall(1);
	expect(field().title).toContain('Ask @coordinator');
	await recall(0);
	expect(field().title).toContain('notify @peer');
	await recall(1);
	expect(field().title).toContain('Ask @coordinator');
	await recall();
	expect(field().title).toContain('notify @all');
	await send(field().value!);
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: 'all',
		text: 'ship',
	});

	// Reopening the room starts a fresh history browse from the visible draft.
	await field().on_input!(value);
	await recall(0);
	await click('room:' + other.id);
	await click('room:' + room.id);
	await recall(2);
	await recall(undefined, value);
	expect(field().title).toContain('notify @peer');
});

test('a leading file keeps the inline recipient, but a leading address overrides it', async () => {
	const { field, first, room, pick, send } = await workspace();
	const { value } = await pick('@"my docs/file.md" check @pe');
	await send(value);
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: 'peer',
		text: '@"my docs/file.md" check',
	});
	await pick('check @pe');
	await field().on_input!('@all check @peer ');
	expect(field().title).toContain('notify @all');
	await send(field().value!);
	expect(first.history(room.id).at(-1)).toMatchObject({
		target: 'all',
		text: 'check @peer',
	});
});

test('a direct message is private to the pair, masked at rest and never shared or replayed', async () => {
	const {
		peer,
		lead,
		agent,
		first,
		room,
		click,
		send,
		field,
		content,
		host,
		open,
		update,
		key,
	} = await workspace();

	await field().on_input!('room draft');
	await click('section:direct');
	await click('direct:' + peer.id);
	expect(field().value).toBe('');
	expect(field().get_completions!('@', 1)).toBeUndefined();
	await send('@all secret');
	expect(field().history).toEqual(['@all secret']);
	expect(host.deliver).toHaveBeenCalledWith(
		expect.objectContaining({ id: peer.id }),
		'@all secret',
		expect.any(AbortSignal),
	);
	const second = open();
	expect(second.direct_history(peer.id, lead.id)[0].text).toBe(
		'@all [masked]',
	);
	expect(second.direct_history(agent.id, lead.id)).toEqual([]);
	second.save_direct(peer.id, lead.id, 'private response');
	update();
	expect(content()).toContain('private response');
	key('escape');
	expect(field().value).toBe('room draft');
	expect(field().history).toEqual([]);
	expect(content()).not.toContain('private response');
	expect(first.history(room.id)).toEqual([]);
	expect(host.deliver).toHaveBeenCalledTimes(1);
});

test('narrow navigation keeps drafts separate, follows membership and can create and invite', async () => {
	const {
		first,
		room,
		other,
		lead,
		agent,
		click,
		key,
		content,
		field,
		panel,
		update,
		host,
	} = await workspace(40);

	const before = field();
	await before.on_input!('first draft');
	await click('browse');
	await click('room:' + other.id);
	await before.on_submit!('first draft', []);
	expect(field().value).toBe('');
	expect(first.history(other.id)).toEqual([]);
	key('g', true);
	await click('room:' + room.id);
	expect(field().value).toBe('first draft');
	first.delete(room.id);
	update();
	expect(content()).not.toContain(room.name);
	panel
		.mockResolvedValueOnce(' support ')
		.mockResolvedValueOnce(agent.id);
	await click('new');
	expect(panel.mock.calls[0][0]).toMatchObject({
		footer: 'Enter create   Esc cancel',
	});
	expect(first.selection(lead.id).current?.name).toBe('support');
	key('g', true);
	await click('invite');
	expect(panel.mock.calls.map(([prompt]) => prompt.kind)).toEqual([
		'input',
		'pick',
	]);
	expect(
		first.selection(lead.id).current?.members.map((m) => m.id),
	).toEqual([lead.id, 'human:local', agent.id]);
	expect(host.deliver).not.toHaveBeenCalled();
});

test('opening and cancelling either dialog keeps the conversation and its draft visible', async () => {
	const { first, lead, room, field, panel, click, spec, host } =
		await workspace();

	await field().on_input!('unsent message');

	for (const action of ['new', 'invite']) {
		const pending = Promise.withResolvers<string | undefined>();
		panel.mockReturnValueOnce(pending.promise);
		const opened = click(action);
		expect(field().value).toBe('unsent message');
		pending.resolve(undefined);
		await opened;
		expect(field().value).toBe('unsent message');
		expect(first.active(lead.id)).toBe(room.id);
		expect(spec.tab_title).toBe('#release');
	}

	expect(panel.mock.calls[0][0]).toMatchObject({
		kind: 'input',
		title: 'Create room',
		placeholder: 'Room name',
	});
	expect(panel.mock.calls[1][0]).toMatchObject({
		kind: 'pick',
		title: 'Invite to #release',
		options: [{ search: expect.stringContaining('/project') }],
	});
	expect(host.deliver).not.toHaveBeenCalled();
});

test('an invitation cannot land in a different room while the filter is open', async () => {
	const { first, room, agent, other, lead, click, panel } =
		await workspace();

	panel.mockImplementationOnce(async () => {
		first.select(lead.id, other.id);

		return agent.id;
	});
	await click('invite');
	expect(first.list(agent.id)).toEqual([]);
	expect(first.list(lead.id).map((r) => r.id)).toEqual([
		room.id,
		other.id,
	]);
});

test('folding the sidebar keeps rows for the closing animation without losing the selection or draft', async () => {
	const { room, nodes, click, field, update } = await workspace();
	const id = 'room:' + room.id;
	await field().on_input!('draft');
	await click('section:rooms');
	update();
	const header = nodes().find((node) => node.id === 'section:rooms');

	if (header?.type !== 'section') throw new Error('No Rooms section');
	expect(header.open).toBe(false);
	const selected = expect.objectContaining({ id, selected: true });
	expect(header.children.flatMap(flatten)).toContainEqual(selected);
	expect(nodes().some((node) => node.id === id)).toBe(false);
	await click('section:rooms');
	expect(nodes()).toContainEqual(selected);
	expect(field().value).toBe('draft');
});

test('mentions, inline replies and selection keep messages in chronological order', async () => {
	const {
		room,
		first,
		peer,
		field,
		click,
		key,
		update,
		content,
		nodes,
	} = await workspace();

	const initial = first.post(
		room.id,
		peer.id,
		'all',
		'Initial question?',
		[],
	);

	first.post(room.id, peer.id, 'all', 'Follow-up', [], {
		reply_to: initial.id,
	});
	update();
	expect(field()).toMatchObject({
		files: true,
		extension_keys: true,
	});
	expect(nodes()).toContainEqual(
		expect.objectContaining({
			id: 'room:' + room.id,
			selected: true,
		}),
	);
	const matches = field().get_completions!('@', 1);
	expect(matches?.options.map((option) => option.id)).toEqual([
		'@coordinator ',
		'@alex ',
		'@peer ',
		'@all ',
	]);
	expect(content()).toContain('1 reply');
	expect(content()).toContain('┊ Peer: Initial question?');
	await field().on_input!('@peer ');
	await click('thread:' + initial.id);
	expect(field().title).toContain('reply to @peer');
	expect(field().get_completions!('@', 1)).toBeUndefined();
	expect(content()).toContain('Cancel reply');
	const details = 'details:' + initial.id;
	expect(nodes().find((node) => node.id === details)).toMatchObject({
		type: 'section',
		open: false,
	});
	await click(details);
	expect(content()).toContain('[Room release › Passive]');
	await click(details);
	expect(content()).not.toContain('[Room release › Passive]');
	key('escape');
	expect(content().indexOf('Initial question?')).toBeLessThan(
		content().indexOf('Follow-up'),
	);
	expect(field().value).toBe('@peer ');
	await click('section:members');
	expect(nodes().some((n) => n.id === 'member:' + peer.id)).toBe(
		false,
	);
	await click('section:members');
	expect(nodes().some((n) => n.id === 'member:' + peer.id)).toBe(
		true,
	);
});

test('short names complete to real aliases and grouped posts keep their own reply actions', async () => {
	const {
		first,
		room,
		peer,
		lead,
		field,
		update,
		nodes,
		click,
		content,
		send,
		host,
	} = await workspace();

	const alias = 'collaboration-session-context-transcripts';
	const writer = { ...peer, id: 'other-session', alias };
	first.invite(room.id, writer);

	const intro = first.post(
		room.id,
		writer.id,
		'all',
		'Review @src/index.ts with @peer',
		[],
	);

	const code = '```ts\n// email @peer\n```';
	const follow = first.post(room.id, writer.id, 'all', code, []);
	update();

	const names = nodes().filter(
		(n) => n.type === 'text' && n.content === 'Transcripts',
	);

	expect(names).toHaveLength(1);
	expect(content()).not.toContain(alias);
	expect(content()).toContain('Review `@src/index.ts` with `@peer`');
	expect(content()).toContain(code);
	expect(field().get_completions!('@Trans', 6)?.options[0].id).toBe(
		'@' + alias + ' ',
	);
	await click('thread:' + follow.id);
	expect(content()).toContain('@' + alias);
	await send('Agreed');
	expect(first.history(room.id).at(-1)).toMatchObject({
		sender: 'human:local',
		via: lead.id,
		target: alias,
		reply_to: follow.id,
	});
	await click('thread:' + intro.id);
	expect(host.deliver).not.toHaveBeenCalled();
	expect(field().title).toContain('reply to @Transcripts');
});

test('only running local agents in the selected room appear above the composer', async () => {
	const { agent, first, room, other, update, click, content } =
		await workspace();

	expect(content()).not.toContain('working…');
	first.invite(room.id, agent);
	update();
	expect(content()).toContain('Api is working…');
	await click('room:' + other.id);
	expect(content()).not.toContain('working…');
});

test('the plan shows reported progress separately from presence and preserves the chat draft', async () => {
	const {
		first,
		room,
		lead,
		peer,
		field,
		content,
		update,
		click,
		key,
	} = await workspace(42);

	const task = first.post(
		room.id,
		lead.id,
		'task',
		'Review the contract',
		[],
		{
			update: {
				change: { kind: 'task', owner: peer.id, depends: [] },
			},
		},
	);

	first.post(room.id, peer.id, 'task', 'Waiting on types', [], {
		reply_to: task.id,
		update: {
			base: task.id,
			change: {
				kind: 'task',
				item: task.id,
				report: 'blocked',
				depends: [],
			},
		},
	});
	update();
	expect(content()).toContain(
		'Shared plan │ 0/1 verified  1 blocked',
	);
	expect(content()).not.toContain('working…');
	await field().on_input!('my draft');
	await click('shared-plan');
	expect(content()).toContain('Task: Peer │ blocked');
	expect(content()).toContain('Last report: Waiting on types');
	key('escape');
	expect(field().value).toBe('my draft');
});

test('badges count incoming posts and direct messages separately without consuming deliveries', async () => {
	const {
		open,
		lead,
		peer,
		first,
		other,
		click,
		update,
		content,
		nodes,
	} = await workspace();

	const second = open();
	second.invite(other.id, peer);
	second.post(other.id, peer.id, 'coordinator', 'Shared note', [
		lead.id,
	]);
	second.save_direct(peer.id, lead.id, 'Private note');
	update();
	const badge = (id: string) => nodes().find((n) => n.id === id);
	expect(badge('room:' + other.id)).toMatchObject({
		label: expect.stringContaining('(1)'),
	});
	await click('section:rooms');
	expect(badge('section:rooms')).toMatchObject({
		label: expect.stringContaining('1 new'),
	});
	await click('section:rooms');
	expect(badge('direct:' + peer.id)).toBeUndefined();
	expect(badge('section:direct')).toMatchObject({
		type: 'section',
		open: false,
		label: expect.stringContaining('1 new'),
	});
	await click('section:direct');
	expect(badge('direct:' + peer.id)).toMatchObject({
		label: expect.stringContaining('(1)'),
	});
	await click('room:' + other.id);
	expect(content()).toContain('Shared note');
	expect(content()).not.toContain('Private note');
	expect(first.unread(lead.id).size).toBe(1);
	await click('direct:' + peer.id);
	expect(content()).toContain('Private note');
	expect(first.unread(lead.id).size).toBe(0);
	expect(first.pending(lead.id)).toHaveLength(1);
});

test('a pending send cannot double-submit or clear a newer draft', async () => {
	const { host, peer, click, send, field, content } =
		await workspace();

	const pending = Promise.withResolvers<string>();
	vi.mocked(host.deliver).mockReturnValueOnce(pending.promise);
	await click('section:direct');
	await click('direct:' + peer.id);
	const first = send('one');
	await send('one');
	await field().on_input!('two');
	pending.resolve('sent');
	await first;
	expect(host.deliver).toHaveBeenCalledTimes(1);
	expect(field().value).toBe('two');
	vi.mocked(host.deliver).mockRejectedValueOnce(new Error('offline'));
	await send('two');
	expect(field().value).toBe('two');
	expect(content()).toContain('offline');
	expect(field().history).toEqual(['one']);
});
