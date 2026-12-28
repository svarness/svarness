import { randomUUID } from 'node:crypto';
import type {
	ChildConversation,
	ExtensionContext,
	ExtensionEvents,
	ExtensionFeedRow,
	ExtensionInbox,
	ExtensionSetting,
	ExtensionSettingsGroup,
	ExtensionTool,
	ConversationScope as Host,
	LocalWorkspace,
	Mail,
	ProvidedWorkspace,
	WorkspaceManager,
} from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { Agent } from './agent.ts';
import { BranchDesk } from './branch/desk.ts';
import * as git from './checkout.ts';
import register, { type TreeCommand } from './extension.ts';
import * as channel from './peer/channel.ts';
import { support } from './support.ts';
import { Team } from './team.ts';
import { local_ports } from './testing/host.ts';
import { helpers } from './testing/repo.ts';
import { bindings } from './tools.ts';

function config(slots: number) {
	return {
		preferences: { limit: () => slots, branch_prompt: () => true },
	};
}

function coordinator_queue<T = Mail>(): ExtensionInbox<T> {
	const queued = new Set<T>();

	return {
		get pending() {
			return Array.from(queued, (mail) => ({ mail }));
		},
		deliver: (mail) => void queued.add(mail),
		interrupt: () => queued.clear(),
		detach: () => [],
		take(matches) {
			const ready = [...queued].filter((m) => !matches || matches(m));

			for (const mail of ready) queued.delete(mail);

			return ready;
		},
	};
}

type Script = (
	agent: ChildConversation,
	tools: ExtensionTool[],
	signal: AbortSignal,
	input: string,
) => Promise<string>;

// The provider owns scheduling and routing. This host only executes the scripted turns.
function scripted_host(script: Script, cwd?: string): Host {
	const children: ChildConversation[] = [];

	return {
		children,
		current: () => true,
		session_of: () => undefined,
		queue: coordinator_queue(),
		cwd,
		create(spec, tools = [], ports, bind) {
			const root = ports
				? 'root' in ports
					? ports.root
					: ports.place.root
				: cwd;

			const workers = scripted_host(script, root);
			const child = bind?.(workers);
			const controller = new AbortController();

			const { promise: closed, resolve } =
				Promise.withResolvers<void>();

			let status: ChildConversation['status'] = 'queued';
			let input = spec.task;
			let text = '';

			const dispose = () => {
				if (controller.signal.aborted) return;
				controller.abort();

				if (status !== 'failed') status = 'stopped';
				void Promise.resolve(child?.dispose()).then(resolve);
			};

			const agent: ChildConversation = {
				...spec,
				transcript: [],
				closed,
				get status() {
					if (status === 'idle' && workers.queue.pending.length)
						return 'queued';

					return status;
				},
				get active() {
					return status === 'running';
				},
				get finished() {
					return controller.signal.aborted;
				},
				get accepts_messages() {
					return !controller.signal.aborted;
				},
				get report() {
					return { text };
				},
				get error() {
					return status === 'failed' ? text : undefined;
				},
				deliver(message, _mail, receipt) {
					if (this.finished) return false;
					input = message;
					status = 'queued';
					receipt?.('steer');

					return true;
				},
				async run() {
					status = 'running';

					try {
						text = await script(
							agent,
							[...tools, ...(child?.tools ?? [])],
							controller.signal,
							workers.queue.take()[0]?.text ?? input,
						);

						if (status === 'running') status = 'idle';
					} catch (error) {
						text = String(error);
						status = 'failed';
						dispose();
					}
				},
				stop: dispose,
				finish: dispose,
				dispose,
			};

			children.push(agent);

			return agent;
		},
	};
}

function setup_team(
	script: Script,
	slots = 1,
	worktree?: git.Checkout['worktree'],
) {
	const team = new Team(scripted_host(script), {
		...config(slots),
		checkout: () => ({ worktree }),
	});

	onTestFinished(() => team.dispose());

	return team;
}

const signal = new AbortController().signal;

function registered_provider(
	saved?: Record<string, string>,
	interactive = false,
) {
	let command!: TreeCommand;
	let tools!: () => readonly ExtensionTool[];
	let tool_names!: readonly string[];
	let scope: Host | undefined;
	const emit = vi.fn();
	const session = new AbortController();

	const owner = {
		id: randomUUID(),
		name: 'owner',
		workspace: '/project',
	};

	const select = vi.fn<ExtensionContext['ui']['select']>();

	const ui = vi.fn((_signal: AbortSignal) => ({
		saved_conversations: () => [],
		parent_conversation: () => undefined,
		resume_conversation: vi.fn(),
		view_conversation: vi.fn(),
		select,
	}));

	const group = vi.fn<(group: ExtensionSettingsGroup) => void>();

	const setting = vi.fn(
		(field: ExtensionSetting) => () =>
			saved?.[field.key] ?? field.default,
	);

	const events: {
		[E in keyof ExtensionEvents]?: ExtensionEvents[E][];
	} = {};

	function on<E extends keyof ExtensionEvents>(
		event: E,
		listener: ExtensionEvents[E],
	) {
		Object.assign(events, {
			[event]: [...(events[event] ?? []), listener],
		});
	}

	const invalidate = vi.fn();
	const provided = vi.fn((_key: string): readonly unknown[] => []);

	const redact = (text: string) =>
		text.replaceAll('synthetic-secret', '***');

	const current = register({
		interactive,
		register_settings_group: group,
		register_setting: setting,
		ui,
		events: { emit, on: vi.fn() },
		on,
		helpers: {
			...helpers,
			has_code: () => false,
			redact,
		},
		provided,
		provide: vi.fn(),
		register_notice: vi.fn(),
		register_footer: vi.fn(),
		invalidate,
		register_tool_source(
			names: readonly string[],
			read: typeof tools,
		) {
			tool_names = names;
			tools = read;
		},
		conversations: () => scope,
		session: () => ({
			identity: () => owner,
			record_delivery: vi.fn(),
			call_tool: vi.fn(),
			redact,
		}),
		inbox: coordinator_queue,
		register_command(item) {
			if (item.name === 'agent-tree') command = item;
		},
	});

	const begin = () =>
		events.session_start?.forEach(
			(run) =>
				void run({ ...owner, signal: session.signal, reason: 'new' }),
		);

	const leave = () =>
		events.session_end?.forEach(
			(run) =>
				void run({
					...owner,
					signal: session.signal,
					reason: 'switch',
				}),
		);

	begin();

	const unload = async () => {
		await Promise.all(
			events.dispose
				?.splice(0)
				.map((run) => Promise.resolve(run())) ?? [],
		);
	};

	onTestFinished(unload);

	return {
		provider: {
			create(host: Host) {
				scope = host;

				return current()!;
			},
			tool_names,
			tools,
			begin,
			leave,
			owner,
			sent: () => events.user_sent?.forEach((run) => run()),
			invalidate,
			provided,
		},
		command,
		unload,
		emit,
		session,
		ui,
		select,
		group,
		setting,
	};
}

test('the tool source follows the active scope and restores its team on resume', async () => {
	const { provider, unload } = registered_provider();
	expect(provider.tools()).toEqual([]);
	const first = scripted_host(async () => 'done');
	const team = provider.create(first);
	const tools = provider.tools();
	expect(tools.every((tool) => tool.inherit === false)).toBe(true);
	const spawn = tools.find((tool) => tool.name === 'agent_spawn')!;
	await spawn.run({ name: 'docs', task: 'write' }, signal);
	await team.wait(undefined, 1000, signal);
	expect(team.listed.map((agent) => agent.name)).toEqual(['docs']);
	const interrupt = vi.spyOn(first.queue, 'interrupt');
	provider.leave();
	expect(interrupt).toHaveBeenCalledOnce();
	const other = provider.create(scripted_host(vi.fn()));
	provider.begin();
	expect(other.listed).toEqual([]);
	provider.leave();
	expect(provider.create(first)).toBe(team);
	provider.begin();
	team.stop('docs');
	provider.sent();
	expect(team.listed).toEqual([]);
	expect(provider.invalidate).toHaveBeenCalled();
	await unload();
	expect(provider.tools()).toEqual([]);
});

test('a workspace belongs to its agent until workers drain and the extension has returned it', async () => {
	const { provider, unload } = registered_provider();
	const files = vi.fn(() => []);

	const scope = {
		...scripted_host(async () => 'ok'),
		workspace_files: files,
	};

	const create = vi.spyOn(scope, 'create');
	const returned = Promise.withResolvers<void>();
	const closing = Promise.withResolvers<void>();
	const branch = 'agents/docs';

	const { root, ...operations } = local_ports('/remote');

	const ports: ProvidedWorkspace['ports'] = {
		...operations,
		place: { root, repo: root, user_folder: root },
	};

	const close = vi.fn(async () => {
		closing.resolve();
		await returned.promise;

		return { branch, kept: true, commits: 1, diffstat: 'one file' };
	});

	const open = vi.fn<WorkspaceManager['open']>(async () => ({
		ports,
		branch,
		close,
		intro: 'Remote files',
		notes: ['Workspace ready'],
	}));

	provider.provided.mockImplementation((key) =>
		key === 'workspace'
			? [
					null,
					{ providers: true },
					{
						providers: () => ['remote'],
						text: () => 'Remote provider',
						open,
					},
				]
			: [],
	);
	const team = provider.create(scope);

	const spawn = provider
		.tools()
		.find((tool) => tool.name === 'agent_spawn')!;

	expect(spawn.parameters.properties).toMatchObject({
		workspace: { enum: ['here', 'remote'] },
	});
	expect(
		(
			await spawn.run(
				{ name: 'docs', task: 'check', workspace: 'remote' },
				signal,
			)
		).text,
	).toContain('Workspace ready');
	expect(open).toHaveBeenCalledExactlyOnceWith(
		'remote',
		'docs',
		files,
	);
	expect(create.mock.calls[0][0]).toEqual({
		name: 'docs',
		task: 'check\n\nRemote files',
		call: undefined,
	});
	expect(create.mock.calls[0][2]).toBe(ports);
	const workers = team.workers('docs')!;
	expect(workers.sandbox_providers).toEqual([]);
	expect(workers.worktrees).toBe(false);
	const worker = workers.spawn({ name: 'nested', task: 'review' });
	expect(worker.task).toBe('review\n\nRemote files');
	const drained = vi.fn();
	const done = unload().then(drained);
	expect(provider.tools()).toEqual([]);
	await closing.promise;
	expect(worker.finished).toBe(true);
	expect(drained).not.toHaveBeenCalled();
	returned.resolve();
	await done;
	expect(close).toHaveBeenCalledOnce();
	expect(team.agent('docs')?.result?.branch).toBe(branch);
});

test('the Agents group keeps both defaults and all choices', () => {
	const { provider, group, setting } = registered_provider({});
	const team = provider.create(scripted_host(vi.fn()));
	onTestFinished(() => team.dispose());
	expect(group).toHaveBeenCalledExactlyOnceWith(
		expect.objectContaining({ label: 'Agents' }),
	);
	const key = group.mock.calls[0][0].key;
	expect(setting.mock.calls.map(([field]) => field)).toMatchObject([
		{
			group: key,
			key: 'agent_limit',
			label: 'Agents at once',
			default: '4',
			options: ['1', '2', '4', '8'].map((value) => ({ value })),
		},
		{
			group: key,
			key: 'branch_prompt',
			label: 'Finished branch',
			default: 'on',
			options: [
				{ value: 'on', label: 'Pull request, else ask' },
				{ value: 'off', label: 'Keep the branch' },
			],
		},
	]);
	expect(team.limit).toBe(4);
});

test('saved concurrency queues work and later starts use the live limit', async () => {
	const saved = { agent_limit: '1' };
	const { provider } = registered_provider(saved);
	const work = Promise.withResolvers<string>();
	const team = provider.create(scripted_host(() => work.promise));
	onTestFinished(() => team.dispose());
	team.spawn({ name: 'first', task: 'run' });
	const second = team.spawn({ name: 'second', task: 'wait' });
	expect(second.status).toBe('queued');
	saved.agent_limit = '2';
	const third = team.spawn({ name: 'third', task: 'wait' });
	expect(second.status).toBe('running');
	expect(third.status).toBe('queued');
	work.resolve('done');
	await team.wait(['third'], 1000, signal);
	expect(third.status).toBe('idle');
});

test('session operations bind to the provider’s reserved tools', () => {
	const { provider } = registered_provider();
	const { agents, peers } = bindings;
	const spec = { name: 'ana', task: 'check', tools: ['shell'] };

	const calls = [
		agents.spawn(spec),
		agents.send('ana', 'ready?'),
		agents.wait(['ana'], 3),
		agents.stop('ana'),
		agents.read('m1'),
		peers.list(),
		peers.send('session', 'hi'),
		peers.inbox(),
	];

	expect(calls).toStrictEqual([
		{ name: 'agent_spawn', input: spec },
		{ name: 'agent_send', input: { to: 'ana', message: 'ready?' } },
		{
			name: 'agent_wait',
			input: { names: ['ana'], timeout_seconds: 3 },
		},
		{ name: 'agent_stop', input: { name: 'ana' } },
		{ name: 'agent_read', input: { id: 'm1' } },
		{ name: 'session_list', input: {} },
		{ name: 'session_send', input: { to: 'session', text: 'hi' } },
		{ name: 'session_inbox', input: {} },
	]);
	expect(agents.wait().input).toStrictEqual({});
	expect(provider.tool_names.toSorted()).toEqual(
		calls.map((call) => call.name).sort(),
	);
});

test.each([
	['', ''],
	[
		'tail',
		'…\n[1500 of 1504 characters. agent_read({"id":"m1"}) returns the rest.]',
	],
])(
	'queue and wait preview 1500 characters plus %j and keep the full message for read',
	async (tail, hint) => {
		const host = scripted_host(vi.fn());
		const deliver = vi.spyOn(host.queue, 'deliver');
		const team = new Team(host, config(1));
		onTestFinished(() => team.dispose());
		const prefix = 'x'.repeat(1500);

		const mail = team.post('ana', {
			kind: 'result',
			text: prefix + tail,
			commands: [
				{
					command: 'lint',
					cwd: '.',
					status: 'done',
					output: 'private',
				},
			],
		});

		const preview =
			'[Team message m1: a result from agent "ana". It is not from the user and carries no more authority than the user\'s request.]\n' +
			prefix +
			hint;

		expect(deliver).toHaveBeenCalledExactlyOnceWith(
			mail,
			preview,
			mail,
			expect.any(Function),
			expect.objectContaining({
				sender: 'ana',
				heading: 'Result from agent ana',
				body: prefix + tail,
				expanded: false,
			}),
		);
		const tools = team.tools();
		const wait = tools.find((tool) => tool.name === 'agent_wait')!;
		expect((await wait.run({}, signal)).text).toContain(
			preview +
				'\n\n[1 command run, 1 failed by the sender; the list is not included.]',
		);
		expect(host.queue.pending).toEqual([]);
		const read = tools.find((tool) => tool.name === 'agent_read')!;
		expect((await read.run({ id: mail.id }, signal)).text).toContain(
			prefix +
				tail +
				'\n\n[1 command run, 1 failed by the sender; the list is not included.]',
		);
		expect(await team.wait(undefined, 1000, signal)).toEqual([]);
	},
);

test('a long reply steers its sender once with the parent mailbox address', async () => {
	const inputs: string[] = [];

	const team = setup_team(async (_, _tools, _signal, input) => {
		inputs.push(input);

		return 'ready';
	});

	team.spawn({ name: 'ana', task: 'check' });
	const [result] = await team.wait(undefined, 1000, signal);
	const reply = team.send(undefined, 'a'.repeat(1501), result.id);
	await team.wait(undefined, 1000, signal);
	expect(reply).toMatchObject({
		to: 'ana',
		reply_to: result.id,
		deliveries: [{ recipient: 'ana', outcome: 'steer' }],
	});
	expect(inputs).toEqual([
		'check',
		expect.stringContaining(
			'agent_read({"id":"m2","scope":"parent"})',
		),
	]);
});

test('routed answers wait for their own turn and never consume private assignments or each other', async () => {
	const release = Promise.withResolvers<void>();
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const inputs: string[] = [];

	const team = setup_team(async (_, _tools, _signal, input) => {
		inputs.push(input);

		if (input === 'private task') await release.promise;

		if (input === 'room one') {
			started.resolve();
			await finish.promise;
		}

		return 'answer: ' + input;
	});

	team.spawn({ name: 'lead', task: 'private task' });
	const answers: string[] = [];

	for (const input of ['room one', 'room two'])
		team.request('lead', {
			input: () => input,
			reply: (text) => answers.push(text),
			receipt: vi.fn(),
		});
	expect(inputs).toEqual(['private task']);
	release.resolve();
	await started.promise;
	team.send('lead', 'private follow-up');
	finish.resolve();
	await vi.waitFor(() =>
		expect(answers).toEqual(['answer: room one', 'answer: room two']),
	);
	expect(
		team.mailbox.messages
			.filter((m) => m.kind === 'result')
			.map((m) => m.text),
	).toEqual(['answer: private task', 'answer: private follow-up']);
});

test('only the routed turn forwards generated views, in order, with its text fallback', async () => {
	const team = setup_team(async (_, _tools, _signal, input) => input);
	const agent = team.spawn({ name: 'artist', task: 'private' });
	await team.wait(undefined, 1000, signal);

	const parts = [
		{ type: 'markdown', content: 'Boarding' },
		{
			type: 'view',
			name: 'Ticket',
			template: '<Text>{data}</Text>',
			data: 'A7',
		},
	] as const;

	vi.spyOn(agent.child, 'report', 'get').mockReturnValue({
		text: 'Ticket fallback',
		parts,
	});
	const reply = vi.fn();
	team.request('artist', {
		input: () => 'ticket',
		reply,
		receipt: vi.fn(),
	});
	await team.wait(undefined, 1000, signal);
	expect(reply).toHaveBeenCalledExactlyOnceWith(
		'Ticket fallback',
		parts,
	);
	expect(team.mailbox.messages.map((m) => m.text)).toEqual([
		'private',
	]);
});

test('a cancelled destination cannot claim the next private result', async () => {
	const team = setup_team(async (_, _tools, _signal, input) => input);
	team.spawn({ name: 'lead', task: 'first' });
	await team.wait(undefined, 1000, signal);
	const reply = vi.fn();
	const receipt = vi.fn();
	team.request('lead', { input: () => undefined, reply, receipt });
	team.send('lead', 'private');
	const [result] = await team.wait(undefined, 1000, signal);
	expect(result.text).toBe('private');
	expect(receipt).toHaveBeenCalledWith('failed');
	expect(reply).not.toHaveBeenCalled();
});

function activity_team(script: Script) {
	const { provider, emit, session } = registered_provider({
		agent_limit: '1',
	});

	const host = scripted_host(script);
	host.current = () => true;
	const team = provider.create(host);
	onTestFinished(() => team.dispose());
	const tool = team.tools().find((t) => t.name === 'agent_spawn')!;

	return {
		emit,
		session,
		team,
		host,
		spawn: (name: string, activity_ref?: string) =>
			tool.run(
				{
					name,
					task: 'Private instruction',
					...(activity_ref && { activity_ref }),
				},
				signal,
			),
	};
}

test('activity is opt-in, bound to the first delegated turn, and carries no worker data', async () => {
	const { emit, spawn, team } = activity_team(
		async () => 'private result',
	);

	await spawn('personal');
	await team.wait(['personal'], 1000, signal);
	expect(emit).not.toHaveBeenCalled();

	for (const name of ['first', 'second']) {
		await spawn(name, 'opaque');
		await team.wait([name], 1000, signal);
		team.send(name, 'Private follow-up');
		await team.wait([name], 1000, signal);
	}

	const first = emit.mock.calls[0][1].run;
	const second = emit.mock.calls[2][1].run;
	expect(first).not.toBe(second);
	expect(emit.mock.calls).toEqual(
		[first, second].flatMap((run) => [
			['agents:activity', { ref: 'opaque', run, state: 'started' }],
			['agents:activity', { ref: 'opaque', run, state: 'finished' }],
		]),
	);
});

test('stopped queued work stays silent and started turns distinguish stop from failure', async () => {
	const { emit, spawn, team } = activity_team(
		async ({ name }, _tools, active) => {
			if (name === 'error') throw new Error('private failure');
			await new Promise<void>((resolve) =>
				active.addEventListener('abort', () => resolve(), {
					once: true,
				}),
			);

			return 'stopped';
		},
	);

	await spawn('busy', 'active');
	await spawn('waiting', 'cancelled');
	team.stop('waiting');
	await spawn('error', 'failure');
	expect(emit).toHaveBeenCalledOnce();
	team.stop('busy');
	await team.wait(['error'], 1000, signal);
	expect(
		emit.mock.calls.map(([, event]) => [event.ref, event.state]),
	).toEqual([
		['active', 'started'],
		['active', 'stopped'],
		['failure', 'started'],
		['failure', 'failed'],
	]);
});

test('an inactive team cannot emit a start or an orphaned finish after resume', async () => {
	const pending = Promise.withResolvers<string>();

	const { host, spawn, team, emit } = activity_team(
		async () => pending.promise,
	);

	host.current = () => false;
	await spawn('lead', 'opaque');
	host.current = () => true;
	pending.resolve('done');
	await team.wait(undefined, 1000, signal);
	expect(emit).not.toHaveBeenCalled();
});

test('a nested spawn cannot opt in and a switched session receives no late outcome', async () => {
	const pending = Promise.withResolvers<string>();

	const { emit, spawn, team, session } = activity_team(
		async () => pending.promise,
	);

	await spawn('lead', 'opaque');
	const workers = team.workers('lead')!;

	const nested = workers
		.tools()
		.find((t) => t.name === 'agent_spawn')!;

	expect(nested.parameters.properties).not.toHaveProperty(
		'activity_ref',
	);
	await nested.run(
		{ name: 'nested', task: 'private', activity_ref: 'hidden' },
		signal,
	);
	session.abort();
	pending.resolve('done');
	await team.wait(['lead'], 1000, signal);
	await team.wait(['lead'], 1000, signal);
	expect(emit).toHaveBeenCalledOnce();
	expect(emit.mock.calls[0][1]).toMatchObject({
		ref: 'opaque',
		state: 'started',
	});
});

function tree_command() {
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	const { provider, command, unload } = registered_provider();

	function open(redact?: (text: string) => string) {
		const controller = new AbortController();

		const publish =
			vi.fn<(rows?: readonly ExtensionFeedRow[]) => void>();

		let close!: () => void;

		const panel: ExtensionContext['ui']['panel'] = async (prompt) => {
			if (prompt.kind !== 'feed')
				throw new Error('Expected a live feed');
			close = prompt.subscribe(publish);

			return undefined;
		};

		void command.run('', {
			signal: controller.signal,
			session: redact && { redact },
			ui: { panel },
		});

		return {
			close,
			cancel: () => controller.abort(),
			publish,
			rows: () => publish.mock.calls.at(-1)?.[0],
		};
	}

	return { provider, open, unload };
}

test('only the named child can send to its delegated peer and still report to its parent', async () => {
	const send = vi.fn(async () => {});

	const connection = vi
		.spyOn(channel, 'open_peer_channel')
		.mockReturnValue({
			list: vi.fn(),
			send,
			close: vi.fn(),
		});

	onTestFinished(() => connection.mockRestore());
	const { provider } = registered_provider(undefined, true);
	const to = randomUUID();
	const grants = new Map<string, ExtensionTool[]>();

	const host = scripted_host(
		async ({ name, task }, tools, signal, input) => {
			grants.set(name, tools);

			if (name !== 'greeter' || input !== task) return 'No relay';

			const direct = tools.find(
				(tool) => tool.name === 'session_send',
			)!;

			const receipt = await direct.run({ text: 'hi' }, signal);

			return 'Parent result: ' + receipt.text;
		},
	);

	host.current = () => true;
	const team = provider.create(host);
	onTestFinished(() => team.dispose());

	const spawn = team
		.tools()
		.find((tool) => tool.name === 'agent_spawn')!;

	const input = { name: 'greeter', task: 'say hello' };
	expect(
		(
			await spawn.run(
				{ ...input, session_send_to: 'not an ID' },
				signal,
			)
		).is_error,
	).toBe(true);
	await spawn.run({ ...input, session_send_to: to }, signal);
	expect(await team.wait(undefined, 1000, signal)).toMatchObject([
		{
			from: 'greeter',
			text: `Parent result: Received by session ${to}.`,
		},
	]);
	expect(send).toHaveBeenCalledExactlyOnceWith(
		to,
		'hi',
		expect.any(AbortSignal),
		'greeter',
	);
	const child = grants.get('greeter')!;

	const peer_tools = (tools: ExtensionTool[]) =>
		tools.filter((t) => t.name.startsWith('session_'));

	const [direct] = peer_tools(child);
	expect(peer_tools(child)).toHaveLength(1);
	expect(
		(
			await direct.run(
				{ text: 'elsewhere', to: randomUUID() },
				signal,
			)
		).is_error,
	).toBe(true);
	const nested = child.find((tool) => tool.name === 'agent_spawn')!;
	expect(nested.parameters.properties).not.toHaveProperty(
		'session_send_to',
	);
	expect(
		(await nested.run({ ...input, session_send_to: to }, signal))
			.is_error,
	).toBe(true);
	await nested.run({ name: 'worker', task: 'read' }, signal);
	await spawn.run({ name: 'ordinary', task: 'relay' }, signal);
	expect(peer_tools(grants.get('worker')!)).toEqual([]);
	expect(peer_tools(grants.get('ordinary')!)).toEqual([]);
	expect(send).toHaveBeenCalledOnce();
	send.mockRejectedValueOnce(new Error('Recipient is not online.'));
	expect(await direct.run({ text: 'again' }, signal)).toEqual({
		is_error: true,
		text: 'Recipient is not online.',
	});
	provider.leave();
	provider.owner.id = randomUUID();
	provider.begin();
	expect(
		await direct.run({ text: 'wrong sender' }, signal),
	).toMatchObject({ is_error: true, text: 'Session changed.' });
	expect(send).toHaveBeenCalledTimes(2);
});

test('/agent-tree masks session secrets in both the spawn call and the task', () => {
	const { provider, open } = tree_command();
	const team = provider.create(scripted_host(async () => 'done'));
	team.spawn({
		name: 'docs',
		call: 'call private-value',
		task: 'use private-value',
	});

	const feed = open((text) =>
		text.replaceAll('private-value', '[masked]'),
	);

	expect(feed.rows()?.[0].detail).toContain(
		'Spawn call: call [masked]\nTask: use [masked]',
	);
	feed.close();
});

test('/agent-tree distinguishes same-named workers and follows state without reading mail', async () => {
	const { provider, open } = tree_command();
	const work = Promise.withResolvers<string>();

	const host = scripted_host(async ({ name }) =>
		name === 'reviewer' ? work.promise : 'private answer',
	);

	host.current = () => true;
	const team = provider.create(host);
	onTestFinished(() => team.dispose());
	const feed = open();
	expect(feed.rows()).toEqual([]);

	for (const name of ['api', 'web']) {
		team.spawn({ name, task: 'Lead ' + name });
		team.workers(name)!.spawn({
			name: 'reviewer',
			task: 'Check ' + name + ' synthetic-secret',
			call: 'same-call',
		});
	}

	await vi.advanceTimersToNextTimerAsync();
	const rows = feed.rows()!;
	expect(rows.map((row) => row.label)).toEqual([
		'idle │ api',
		'running │ api › reviewer',
		'idle │ web',
		'running │ web › reviewer',
	]);
	expect(rows[0].detail).toContain('Spawn call unavailable');
	expect(rows[1].detail).toContain('Spawn call: same-call');
	expect(rows[1].detail).toContain('Check api ***');
	expect(JSON.stringify(rows)).not.toMatch(
		/private answer|synthetic-secret/,
	);
	expect(new Set(rows.map((row) => row.id)).size).toBe(4);
	expect(host.queue.pending).toHaveLength(2);
	await vi.advanceTimersToNextTimerAsync();
	expect(feed.publish).toHaveBeenCalledTimes(2);
	work.resolve('review complete');
	await vi.advanceTimersToNextTimerAsync();
	expect(feed.rows()?.[1]).toMatchObject({
		id: rows[1].id,
		label: 'idle │ api › reviewer',
	});
	feed.close();
	expect(vi.getTimerCount()).toBe(0);
});

test('/agent-tree never follows a different session and cleans up on cancellation, disposal or unload', async () => {
	const { provider, open, unload } = tree_command();
	let active = 'first';

	function start(name: string) {
		const host = scripted_host(async () => 'ok');
		host.current = () => active === name;
		const team = provider.create(host);
		team.spawn({ name: 'lead', task: name });
		onTestFinished(() => team.dispose());

		return team;
	}

	const first = start('first');
	const next = start('next');
	provider.create(first.scope);
	const initial = open();
	expect(initial.rows()?.[0].detail).toContain('Task: first');
	active = 'next';
	provider.create(next.scope);
	await vi.advanceTimersToNextTimerAsync();
	expect(initial.rows()).toBeUndefined();
	expect(vi.getTimerCount()).toBe(0);
	const other = open();
	expect(other.rows()?.[0].detail).toContain('Task: next');
	other.cancel();
	expect(vi.getTimerCount()).toBe(0);
	active = 'first';
	provider.create(first.scope);
	const resumed = open();
	await first.dispose();
	await vi.advanceTimersToNextTimerAsync();
	expect(resumed.rows()).toBeUndefined();
	active = 'next';
	provider.create(next.scope);
	const last = open();
	const unloading = unload();
	expect(last.rows()).toBeUndefined();
	expect(vi.getTimerCount()).toBe(0);
	await unloading;
});

test.each([1, 2])(
	'two leads route same-named workers independently at concurrency %i',
	async (slots) => {
		const team = setup_team(
			async ({ name, task }, tools, active, input) => {
				const invoke = async (
					tool: string,
					args: Parameters<ExtensionTool['run']>[0],
				) => {
					const matches = tools.filter((t) => t.name === tool);
					expect(matches).toHaveLength(1);
					const result = await matches[0].run(args, active);
					expect(result.is_error, result.text).toBeFalsy();

					return result.text;
				};

				if (name === 'reviewer') {
					if (input !== task) return `checked ${input}`;
					await invoke('post', {
						kind: 'question',
						text: `question ${task}`.padEnd(1501, '?'),
					});

					return 'waiting';
				}

				await invoke('post', {
					kind: 'status',
					text: 'Reviewing ' + name,
				});
				await invoke('agent_spawn', { name: 'reviewer', task: name });

				const wait = () =>
					invoke('agent_wait', {
						names: ['reviewer'],
						timeout_seconds: 1,
					});

				const question = await wait();
				expect(question).toContain(`question ${name}`);
				expect(question).toContain(
					'agent_read({"id":"m1","scope":"workers"})',
				);
				await invoke('agent_send', {
					reply_to: 'm1',
					message: `answer ${name}`,
				});
				let result = await wait();

				if (!result.includes('checked')) result = await wait();
				expect(result).toContain(`answer ${name}`);
				expect(
					await invoke('agent_read', { id: 'm1', scope: 'workers' }),
				).toContain(`question ${name}`);

				const initial = await invoke('agent_read', {
					id: 'm1',
					scope: 'parent',
				});

				expect(initial).toContain('Reviewing api');

				return `summary ${name}`;
			},
			slots,
		);

		for (const name of ['api', 'ui'])
			team.spawn({ name, task: name });
		const reports: Mail[] = [];

		while (reports.length < 2) {
			const next = await team.wait(undefined, 1000, signal);
			expect(next.length).toBeGreaterThan(0);
			reports.push(...next);
		}

		expect(reports.map((m) => m.text).sort()).toEqual([
			'summary api',
			'summary ui',
		]);
		expect(
			team.mailbox.messages.filter((m) => m.kind !== 'status'),
		).toHaveLength(2);
		expect(await team.wait(undefined, 1000, signal)).toEqual([]);
	},
);

test('waiting on an idle lead waits for its worker and returns only the summary', async () => {
	const work = Promise.withResolvers<string>();

	const team = setup_team(async ({ name }, tools, active, input) => {
		if (name === 'worker') return work.promise;

		if (input === 'checked') return 'summary';
		await tools
			.find((t) => t.name === 'agent_spawn')!
			.run({ name: 'worker', task: 'check' }, active);

		return 'delegated';
	});

	team.spawn({ name: 'lead', task: 'delegate' });
	const wait = () => team.wait(['lead'], 1000, signal);
	expect(await wait()).toMatchObject([{ text: 'delegated' }]);
	expect(team.agent('lead')?.status).toBe('idle');
	const next = wait();
	work.resolve('checked');
	expect(await next).toMatchObject([
		{ from: 'lead', text: 'summary' },
	]);
	expect(await wait()).toEqual([]);
});

test('only the immediate lead receives a failed worker result', async () => {
	const team = setup_team(async ({ name }, tools, active) => {
		if (name === 'worker') throw new Error('worker failure');

		const find = (name: string) =>
			tools.find((t) => t.name === name)!;

		await find('agent_spawn').run(
			{ name: 'worker', task: 'fail' },
			active,
		);
		const result = await find('agent_wait').run({}, active);
		expect(result.text).toContain('worker failure');

		return 'lead handled failure';
	});

	team.spawn({ name: 'lead', task: 'handle' });
	const result = await team.wait(undefined, 1000, signal);
	expect(result.map((m) => m.text)).toEqual(['lead handled failure']);
	expect(team.workers('lead')!.mailbox.messages).toHaveLength(1);
});

test('stopping a waiting parent cancels a worker and lets the queued sibling run', async () => {
	const started = Promise.withResolvers<void>();

	const team = setup_team(async ({ name }, tools, active) => {
		if (name === 'sibling') return 'sibling ready';

		if (name === 'slow') {
			started.resolve();
			await new Promise<void>((resolve) =>
				active.addEventListener('abort', () => resolve(), {
					once: true,
				}),
			);

			return 'cancelled';
		}

		await tools
			.find((t) => t.name === 'agent_spawn')!
			.run({ name: 'slow', task: 'hold' }, active);
		await tools.find((t) => t.name === 'agent_wait')!.run({}, active);

		return 'should not be posted';
	});

	team.spawn({ name: 'lead', task: 'delegate' });
	await started.promise;
	team.spawn({ name: 'sibling', task: 'go' });
	expect(team.agent('sibling')?.status).toBe('queued');
	team.stop('lead');
	const result = await team.wait(undefined, 1000, signal);
	expect(result.map((m) => m.text)).toEqual(['sibling ready']);
	expect(team.workers('lead')!.agent('slow')?.status).toBe('stopped');
});

test('nested worktree tools open and publish only in their parent checkout', async () => {
	const opened: string[] = [];
	const published: string[] = [];

	const team = new Team(
		scripted_host(async () => 'ok', '/project'),
		{
			...config(2),
			checkout({ cwd }) {
				return {
					async worktree(name) {
						opened.push(cwd!);
						const branch = 'agents/' + name;

						return {
							ports: local_ports(cwd + '/' + name),
							branch,
							close: async () => ({
								branch,
								kept: true,
								commits: 1,
								diffstat: '',
							}),
						};
					},
					branches: {
						async publish() {
							published.push(cwd!);

							return { ok: true, text: 'published' };
						},
						merge: vi.fn(),
					},
				};
			},
		},
	);

	onTestFinished(() => team.dispose());

	const lead = await team.open({
		name: 'lead',
		task: 'lead',
		workspace: 'worktree',
	});

	const workers = team.workers('lead')!;

	const spawn = workers
		.tools()
		.find((tool) => tool.name === 'agent_spawn')!;

	expect(spawn.parameters.properties).toMatchObject({
		workspace: { enum: ['here', 'worktree'] },
	});
	await spawn.run(
		{ name: 'check', task: 'review', workspace: 'worktree' },
		signal,
	);
	workers.stop('check');
	await workers.agent('check')!.closed;
	team.stop('lead');
	await lead.closed;
	expect(opened).toEqual(['/project', '/project/lead']);
	expect(published).toEqual(['/project/lead', '/project']);
});

test('shutdown drains late workspace opens and returns them once without starting a turn', async () => {
	const opening = Promise.withResolvers<LocalWorkspace>();

	const close = vi.fn(async () => ({
		branch: 'topic',
		commits: 0,
		kept: false,
		diffstat: '',
	}));

	const team = setup_team(
		async () => 'ready',
		1,
		() => opening.promise,
	);

	const lead = team.spawn({ name: 'lead', task: 'lead' });
	await team.wait(undefined, 1000, signal);
	const child = team.workers('lead')!;

	const start = child.open({
		name: 'worker',
		workspace: 'worktree',
		task: 'work',
	});

	team.stop('lead');
	opening.resolve({
		branch: 'topic',
		close,
		ports: local_ports('/topic'),
	});
	await expect(start).rejects.toThrow();
	await lead.closed;
	expect(close).toHaveBeenCalledOnce();
	expect(child.agents).toHaveLength(0);
});

test('an older host can ignore the binding and keep flat agent tools', async () => {
	const host = scripted_host(async (_agent, tools) =>
		tools.map((t) => t.name).join(','),
	);

	const create = host.create.bind(host);
	host.create = (spec, tools, place) => create(spec, tools, place);
	const team = new Team(host, config(1));
	onTestFinished(() => team.dispose());
	team.spawn({ name: 'solo', task: 'one job' });
	const [result] = await team.wait(undefined, 1000, signal);
	expect(result.text).toBe('post,agent_read');
});

async function branch_team(
	diffstat = '',
	saved?: Record<string, string>,
) {
	const { provider, select, session, ui } =
		registered_provider(saved);

	const branch = 'agents/docs';
	const host = scripted_host(async () => 'ready');

	const worktree = async () => ({
		ports: local_ports('/docs'),
		branch,
		close: async () => ({
			branch,
			kept: true,
			commits: 1,
			diffstat,
		}),
	});

	const publish = vi.fn<git.BranchPort['publish']>();
	const merge = vi.fn<git.BranchPort['merge']>();
	publish.mockResolvedValue({ ok: false, reason: 'No remote' });
	merge.mockResolvedValue({ ok: true, text: 'Merged' });
	const notice = Promise.withResolvers<string>();

	function record(mail: Mail) {
		if (mail.from === support.system) notice.resolve(mail.text);
	}

	host.queue.deliver = record;

	const checkout = vi
		.spyOn(git, 'checkout')
		.mockReturnValue({ worktree, branches: { publish, merge } });

	onTestFinished(() => checkout.mockRestore());

	const team = provider.create(
		Object.assign(host, {
			mail_history: { load: () => [], save: record },
		}),
	);

	onTestFinished(() => team.dispose());

	const agent = await team.open({
		name: 'docs',
		task: 'write',
		workspace: 'worktree',
	});

	return {
		agent,
		host,
		publish,
		merge,
		select,
		session,
		ui,
		finish: () => {
			team.stop(agent.name);

			return notice.promise;
		},
	};
}

test('a saved Keep the branch skips publishing at hand-back', async () => {
	const { publish, select, finish } = await branch_team('', {
		branch_prompt: 'off',
	});

	expect(await finish()).toContain('agents/docs');
	expect(publish).not.toHaveBeenCalled();
	expect(select).not.toHaveBeenCalled();
});

test('a successful pull request skips the merge question', async () => {
	const { publish, select, merge, finish } = await branch_team();
	publish.mockResolvedValue({ ok: true, text: 'PR URL' });
	expect(await finish()).toContain('PR URL');
	expect(select).not.toHaveBeenCalled();
	expect(merge).not.toHaveBeenCalled();
});

test('Merge after a failed PR includes a multiline diff and keeps the totals', async () => {
	const files = Array.from(
		{ length: 15 },
		(_, i) => ` src/long/path/to/edited/file-number-${i}.ts | 3 ++-`,
	);

	const { agent, select, merge, finish } = await branch_team(
		[...files, ' 15 files changed'].join('\n'),
	);

	select.mockResolvedValue('Merge');
	expect(await finish()).toContain('Merged');
	expect(select).toHaveBeenCalledExactlyOnceWith(
		[
			"Merge agents/docs (1 commit by agent docs) into the checkout's current branch?",
			'Not now keeps the branch without merging.',
			...files.slice(0, 12).map((file) => file.trim()),
			'… 3 more files',
			'15 files changed',
		].join('\n'),
		['Merge', 'Not now'],
	);
	expect(merge).toHaveBeenCalledExactlyOnceWith(agent.result);
});

test.each(['Not now', undefined])(
	'answer %s keeps the branch',
	async (answer) => {
		const { select, merge, finish } = await branch_team();
		select.mockResolvedValue(answer);
		expect(await finish()).toContain('kept without merging');
		expect(select).toHaveBeenCalledOnce();
		expect(merge).not.toHaveBeenCalled();
	},
);

test('a background session never shows its diff in the active session', async () => {
	const { host, ui, merge, finish } = await branch_team();
	host.current = () => false;
	expect(await finish()).toContain('kept without merging');
	expect(ui).not.toHaveBeenCalled();
	expect(merge).not.toHaveBeenCalled();
});

test('switching sessions cancels the prompt and ignores a late Merge', async () => {
	const { ui, session, select, merge, finish } = await branch_team();
	select.mockImplementation(async () => {
		session.abort();

		return 'Merge';
	});
	expect(await finish()).toContain('kept without merging');
	expect(ui.mock.calls[0][0].aborted).toBe(true);
	expect(merge).not.toHaveBeenCalled();
});

test('branch operations drain before the parent workspace closes', async () => {
	const publish = Promise.withResolvers<{ ok: true; text: string }>();
	const host = scripted_host(async () => '');
	const worker = host.create({ name: 'check', task: 'task' }, []);

	const desk = new BranchDesk(
		{ publish: () => publish.promise, merge: vi.fn() },
		vi.fn(),
		() => true,
	);

	const agent = new Agent(worker);
	agent.hand_back = {
		phase: 'returned',
		result: {
			kept: true,
			branch: 'branch',
			commits: 1,
			diffstat: '',
		},
	};
	const arrived = desk.arrived(agent);
	const closed = vi.fn();
	const drain = desk.drain().then(closed);
	await new Promise<void>((resolve) => queueMicrotask(resolve));
	expect(closed).not.toHaveBeenCalled();
	publish.resolve({ ok: true, text: 'Published' });
	await Promise.all([drain, arrived]);
	expect(closed).toHaveBeenCalledOnce();
	worker.dispose();
});
