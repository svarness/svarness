import { open_context } from '@svarness/context';
import { Conversation, loaded_skills } from '@svarness/core';
import type { ReplyEvent, WorkspaceTools } from '@svarness/domain';
import {
	codemode_sessions,
	create_workspace_ports,
	create_workspace_tools,
	run_codemode,
} from '@svarness/local';
import {
	bind_model,
	create_agent_source,
	type AgentContext,
} from '@svarness/model';
import {
	assistant_message,
	tool_call,
} from '@svarness/model/testing';
import {
	observe_model,
	open_observability,
} from '@svarness/observability';
import { open_database } from '@svarness/sqlite';
import { open_telemetry } from '@svarness/telemetry';
import { temp_folder } from '@svarness/test-support';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';

const session = () => 'script';
const scope = { workspace: '/w', session, messages: () => [] };
const signal = new AbortController().signal;

const files = {
	read: async () => 'private file',
	list: async () => 'private listing',
};

function script_model(
	code: string,
	tools: WorkspaceTools = {
		...files,
		codemode: run_codemode.bind(undefined, files),
	},
	agent?: () => AgentContext,
) {
	let first = true;

	const request = async () => {
		if (!first) return assistant_message([], 1);
		first = false;

		return assistant_message(
			[tool_call('outer', 'codemode', { code })],
			1,
		);
	};

	return bind_model(request, tools, undefined, undefined, agent);
}

test('a codemode batch announces only the skills it successfully reads', async () => {
	const dir = temp_folder('svarness-script-skills-');
	const paths = ['README.md'];
	writeFileSync(join(dir, 'README.md'), 'Notes');

	for (const name of ['review', 'release', 'blocked']) {
		const folder = join(dir, '.agents', 'skills', name);
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, 'SKILL.md'),
			`---\nname: ${name}\ndescription: Use for ${name}.\n---\nInstructions.`,
		);
		paths.push(`.agents/skills/${name}/SKILL.md`);
	}

	const agent = create_agent_source(dir, () => true, dir);
	const tools = await create_workspace_tools(dir);

	const code = `
		const paths = ${JSON.stringify(paths)};
		return await gather(tools.workspace.read, paths.map(path => ({path})));`;

	const chat = new Conversation({
		model: script_model(code, tools, agent.context),
		hooks: () => ({
			before: async ({ input }) =>
				input.path === '.agents/skills/blocked/SKILL.md'
					? 'blocked'
					: undefined,
		}),
	});

	await chat.send('read the skills');
	expect(loaded_skills(chat.messages).sort()).toEqual([
		'release',
		'review',
	]);
	expect(chat.messages.at(-1)?.reads ?? []).toEqual([]);
});

test('parallel script calls have one parent, no additional chat events and no payload text', async () => {
	using db = open_database(':memory:');

	const observability = open_observability(db, {
		redact: (text) => text,
	});

	const source = script_model(`
		await Promise.all([tools.workspace.read({path:'hidden'}), tools.workspace.list()]);
		const found = await tools.extensions.demo_catalog__search({query:'match'});
		try { await tools.extensions.demo_catalog__search({query:'hidden'}) }
		catch (e) { return found + ':' + e.message }
	`);

	const model = observe_model(source, { observability }, scope);
	const events: ReplyEvent[] = [];
	const queries: unknown[] = [];
	await model.reply({
		signal,
		messages: [],
		on_event: (event) => events.push(event),
		hooks: {
			before: async ({ name, input }) => {
				if (name === 'demo_catalog__search')
					queries.push(input.query);

				return undefined;
			},
			after: async ({ name }, result) => {
				if (name === 'demo_catalog__search')
					return result.is_error ? 'caught' : 'found';
			},
		},
		extra_tools: [
			{
				name: 'demo_catalog__search',
				description: 'test',
				parameters: {},
				codemode: 'only',
				run: async ({ query }) => ({
					text: 'private result',
					is_error: query === 'hidden',
				}),
			},
		],
	});
	expect(queries).toEqual(['match', 'hidden']);
	expect(events.map((event) => event.type)).toEqual([
		'request',
		'tool_start',
		'tool_end',
		'request',
	]);
	expect(events[2]).toMatchObject({
		is_error: false,
		detail: { output: 'found:caught' },
	});
	const { spans } = observability.trace(session()).prompts[0].runs[0];
	const parent = spans.find((span) => span.name === 'codemode')!;

	const children = spans.filter(
		(span) => span.parent_id === parent.id,
	);

	expect(children.map((s) => [s.name, s.failed])).toEqual([
		['read', false],
		['list', false],
		['demo_catalog__search', false],
		['demo_catalog__search', true],
	]);

	for (const child of children) {
		const detail = observability.span(session(), child.id)!;
		expect(detail).toMatchObject({
			parent_id: parent.id,
			output: null,
			arguments: null,
		});
		expect(detail.duration_ms).toBeGreaterThanOrEqual(0);
		expect(detail.events?.map((e) => e.type)).toEqual([
			'tool_start',
			'tool_end',
		]);
		expect(JSON.stringify(detail)).not.toMatch(/hidden|private/);
		expect(
			observability.span(session(), detail.events![1].id)?.parent_id,
		).toBe(parent.id);
	}
});

test('a script tool record carries its run metrics and no script text', async () => {
	using db = open_database(':memory:');

	const observability = open_observability(db, {
		redact: (text) => text,
	});

	const events: ReplyEvent[] = [];

	const model = observe_model(
		script_model(`
			await tools.workspace.read({path:'logged'});
			try { await tools.extensions.demo_catalog__search({query:'hidden'}) }
			catch {}
			throw new Error('script stopped')
		`),
		{ observability },
		scope,
	);

	await model.reply({
		signal,
		messages: [],
		on_event: (event) => events.push(event),
		extra_tools: [
			{
				name: 'demo_catalog__search',
				description: 'test',
				parameters: {},
				codemode: 'only',
				run: async () => ({ text: 'private result', is_error: true }),
			},
		],
	});

	const end = events.find(
		(event): event is Extract<ReplyEvent, { type: 'tool_end' }> =>
			event.type === 'tool_end' && event.name === 'codemode',
	);

	expect(end).toMatchObject({
		is_error: true,
		metrics: { calls: 2, failures: 1 },
	});

	const { metrics } = end!;

	for (const value of [
		metrics!.queueMs,
		metrics!.startupMs,
		metrics!.elapsedMs,
		metrics!.toolMs,
		metrics!.inputBytes,
		metrics!.outputBytes,
	])
		expect(Number.isFinite(value)).toBe(true);
	const { spans } = observability.trace(session()).prompts[0].runs[0];
	const parent = spans.find((span) => span.name === 'codemode')!;
	const detail = observability.span(session(), parent.id)!;
	const payload = detail.events!.at(-1)!.payload;
	expect(payload).toMatchObject({
		metrics: { calls: 2, failures: 1 },
	});
	// SAFETY: the match above asserts this event carries a metrics object,
	// and the trace stores payloads as plain JSON.
	expect(
		Object.keys((payload as { metrics: object }).metrics).sort(),
	).toEqual(
		[
			'calls',
			'elapsedMs',
			'failures',
			'inputBytes',
			'outputBytes',
			'queueMs',
			'reused',
			'startupMs',
			'toolMs',
		].sort(),
	);
});

test('usage and report totals count the script once, even when a nested call fails', async () => {
	using db = open_database(':memory:');

	const observability = open_observability(db, {
		redact: (text) => text,
	});

	const telemetry = open_telemetry(db);

	const scripts = codemode_sessions();
	const dir = temp_folder('script-usage-');
	writeFileSync(join(dir, 'a'), 'contents');
	const tools = await create_workspace_tools(dir);
	tools.bind_codemode_environment(() =>
		scripts.environment(session()),
	);

	const source = script_model(
		`return await Promise.allSettled([
			tools.workspace.read({ path: 'a' }), tools.workspace.list()
		])`,
		tools,
	);

	const chat = new Conversation({
		model: observe_model(source, { observability }, scope),
		hooks: () => ({
			before: async ({ name }) =>
				name === 'list' ? 'denied' : undefined,
		}),
	});

	await chat.send('run script');
	telemetry.record(
		'/w',
		session(),
		0,
		chat.messages.at(-1)!.telemetry!,
	);
	const usage = telemetry.usage('/w', session());
	expect(usage.totals).toMatchObject({ tools: 1, tool_errors: 0 });
	expect(usage.tools).toMatchObject([{ name: 'codemode', calls: 1 }]);
	const range = { from: 0, to: Date.now() + 1 };
	const measures = scripts.measures(session())!;
	expect(observability.tools(range).scripts).toEqual({
		runs: measures.runs,
		succeeded_with_failures: 1,
		queue_ms: measures.queueMs,
		startup_ms: measures.startupMs,
		reused: measures.reused,
		input_bytes: measures.inputBytes,
		output_bytes: measures.outputBytes,
	});
	const { totals } = observability.overview(range);
	expect(totals).toMatchObject({
		tool_calls: usage.totals.tools,
		tool_errors: usage.totals.tool_errors,
		error_rate: 0,
		nested_tool_calls: 2,
		nested_tool_errors: 1,
	});
	expect(
		observability.trace(session()).prompts[0].runs[0],
	).toMatchObject({
		tools: 1,
		nested_tools: 2,
		failures: 1,
	});
});

test('scripts use the turn’s file changes, shell and hooks, including undo', async () => {
	const dir = temp_folder('svarness-script-');

	const { tools, writer, shell } = await create_workspace_ports(dir);

	const commands = vi.spyOn(shell, 'run');

	const code = `
		await tools.workspace.write_file({path:'a',contents:'one'});
		await tools.workspace.edit_file({path:'a',old_text:'one',new_text:'two'});
		const read = await tools.workspace.read({path:'a'});
		const command = await tools.shell.run({command:'cat a'});
		await tools.shell.run({command:' '.repeat(16385) + 'true', timeout_seconds:601});
		try { await tools.workspace.write_file({path:'b',contents:'three'}) }
		catch (e) { return [read, command, e.message] }
	`;

	const chat = new Conversation({
		model: script_model(code.padEnd(17_000), tools),
		writer,
		shell,
		hooks: () => ({
			before: async ({ input }) =>
				input.path === 'b' ? 'blocked' : undefined,
			after: async ({ name }, { text }) =>
				name === 'read' ? text.toUpperCase() : undefined,
		}),
	});

	await chat.send('write, edit and inspect');
	const output = chat.messages.at(-1)?.commands?.at(-1)?.output;
	expect(output).toContain('TWO');
	expect(output).toContain('two');
	expect(output).toContain('blocked');
	expect(
		commands.mock.calls.map(([, options]) => options.timeout_ms),
	).toEqual([undefined, 601_000]);
	expect(existsSync(join(dir, 'b'))).toBe(false);
	expect((await chat.undo()).reverted).toBe(2);
	expect(existsSync(join(dir, 'a'))).toBe(false);
});

test('a script can inspect failed commands and gather files without bypassing hooks', async () => {
	const dir = temp_folder('script-structured-');
	const { tools, shell } = await create_workspace_ports(dir);
	writeFileSync(join(dir, 'a.txt'), 'one');
	writeFileSync(join(dir, 'b.txt'), 'do not expose');
	const seen: string[] = [];

	const code = `
   const page = await tools.workspace.list({path:'.'});
   const selected = await gather(tools.workspace.read, page.entries.map(({name})=>({path:name})));
   const failed = await tools.shell.run({command:'printf useful; exit 7'});
   const masked = await tools.shell.run({command:'printf hidden'});
   let denied;
   try { await tools.shell.run({command:'printf blocked'}) } catch (e) { denied=e.message }
   return [page.truncated, selected, failed.output, failed.exit_code, masked, denied];
 `;

	const chat = new Conversation({
		model: script_model(code, tools),
		shell,
		hooks: () => ({
			before: async ({ name, input }) => {
				seen.push(name);

				if (
					input.path === 'b.txt' ||
					input.command === 'printf blocked'
				)
					return 'denied';
			},
			after: async ({ input }) =>
				input.command === 'printf hidden' ? 'masked' : undefined,
		}),
	});

	try {
		await chat.send('inspect');
		expect(chat.error).toBeUndefined();
		const output = chat.messages.at(-1)?.commands?.at(-1)?.output;
		expect(output).toBe(
			JSON.stringify([
				false,
				[
					{ ok: true, value: 'one' },
					{ ok: false, error: 'denied' },
				],
				'useful',
				7,
				'masked',
				'denied',
			]),
		);
		expect(seen).toEqual([
			'codemode',
			'list',
			'read',
			'read',
			'run_command',
			'run_command',
			'run_command',
		]);
	} finally {
		chat.dispose();
	}
});

test('background commands outlive their scripts and later scripts can inspect and stop them', async () => {
	const tools = await create_workspace_tools(
		temp_folder('script-task-'),
	);

	const sessions = codemode_sessions();
	tools.bind_codemode_environment(() => sessions.environment('test'));

	const scripts = [
		`
			const task = await tools.shell.start({ command: 'first' });
			store('first', task.id);
			return task.status;
		`,
		`
			const task = await tools.shell.run({ command: 'second' });
			store('second', task.id);
			return task.status;
		`,
		`
			const first = await tools.shell.status({ id: load('first') });
			const second = await tools.shell.status({ id: load('second') });
			return [first.command, first.status, second.command, second.status];
		`,
		`
			const first = await tools.shell.cancel({ id: load('first') });
			const second = await tools.shell.cancel({ id: load('second') });
			return [first.status, first.output, second.status, second.output];
		`,
	].map((code, i) => tool_call('script-' + i, 'codemode', { code }));

	const foreground = Promise.withResolvers<void>();

	const chat = new Conversation({
		shell: {
			cwd: '/w',
			async run(command, { signal }) {
				if (command === 'second') foreground.resolve();

				await new Promise<void>((resolve) =>
					signal.addEventListener('abort', () => resolve(), {
						once: true,
					}),
				);

				return {
					exit_code: null,
					output: command + ' ended',
					timed_out: false,
					omitted: 0,
				};
			},
		},
		model: bind_model(async () => {
			const script = scripts.shift();

			return assistant_message(script ? [script] : 'Done');
		}, tools),
	});

	try {
		const done = chat.send('start both');
		await Promise.race([foreground.promise, done]);
		chat.tasks.background(chat.tasks.foreground[0].id);
		await done;
		expect(chat.error).toBeUndefined();

		const results = chat.messages[1].commands
			?.filter((run) => run.tool === 'codemode')
			.map((run) => run.output);

		expect(results).toEqual([
			'running',
			'running',
			JSON.stringify(['first', 'running', 'second', 'running']),
			JSON.stringify([
				'stopped',
				'first ended',
				'stopped',
				'second ended',
			]),
		]);
	} finally {
		chat.dispose();
	}
});

test('scripts filter stored and fresh command output without replaying either log', async () => {
	using db = open_database(':memory:');
	const context = open_context(db).store('/w', 'script');

	const output =
		'needle at start\n' + 'passing test\n'.repeat(6000) + 'last line';

	const calls = [
		tool_call('first', 'run_command', { command: 'tests' }),
		tool_call('filter', 'codemode', {
			code: `
			const hits = await tools.context.search({query:'needle'});
			const stored = await tools.context.get({id: hits[0].id});
			const fresh = await tools.shell.run({command:'more tests'});
			return [stored.endsWith(fresh.output), stored.includes('needle at start'), fresh.output.endsWith('last line')];
		`,
		}),
	];

	const chat = new Conversation({
		context: () => context,
		shell: {
			cwd: '/w',
			run: async () => ({
				output,
				exit_code: 0,
				timed_out: false,
				omitted: 0,
				full_output_path: '/tmp/log',
			}),
		},
		model: bind_model(
			async () => {
				const call = calls.shift();

				return assistant_message(call ? [call] : 'Done');
			},
			{ ...files, codemode: run_codemode.bind(undefined, files) },
		),
	});

	await chat.send('check');
	expect(chat.error).toBeUndefined();
	const reply = chat.messages[1];
	expect(reply.commands?.at(-1)?.output).toBe('[true,true,true]');
	const replay = JSON.stringify(reply.tool_context);
	expect(replay).toContain('context source');
	expect(replay).not.toContain('passing test\\n'.repeat(200));
	expect(context.search('needle')).toHaveLength(1);
	chat.dispose();
});

test('scripts page and edit large files through the same tools as direct calls', async () => {
	const dir = temp_folder('svarness-paging-');

	const { tools, writer } = await create_workspace_ports(dir);
	const path = join(dir, 'notes');
	const prefix = 'a line of text\n'.repeat(80_000);
	const original = prefix + 'one  \ntwo\nlast\n';
	writeFileSync(path, original);

	const code = `
		const page = await tools.workspace.read({path:'notes', offset:80001, limit:2});
		await tools.workspace.edit_file({path:'notes', edits:[
			{old_text:'one\\ntwo', new_text:'joined'},
			{old_text:'last', new_text:'end'}
		]});
		await tools.workspace.edit_file({path:'notes', old_text:'end', new_text:'z'.repeat(300000)});
		return page;
	`;

	const chat = new Conversation({
		model: script_model(code, tools),
		writer,
	});

	await chat.send('read a page and replace the last lines');
	const output = chat.messages.at(-1)?.commands?.at(-1)?.output;
	expect(output).toMatch(/^one  \ntwo\n/);
	expect(output).not.toContain('last');
	expect(readFileSync(path, 'utf8')).toBe(
		prefix + 'joined\n' + 'z'.repeat(300_000) + '\n',
	);
	expect((await chat.undo()).reverted).toBe(2);
	expect(readFileSync(path, 'utf8')).toBe(original);
});

test('returning while a write awaits a hook cancels the call before it can write', async () => {
	const pending = Promise.withResolvers<void>();
	let child: AbortSignal | undefined;
	let writes = 0;

	const model = script_model(`
		tools.workspace.write_file({path:'late',contents:'x'});
		return await tools.workspace.list();
	`);

	await model.reply({
		messages: [],
		signal,
		on_event() {},
		hooks: {
			async before({ name }, signal) {
				if (name !== 'write_file') return;
				child = signal;
				await pending.promise;

				return undefined;
			},
		},
		async on_change() {
			writes++;

			return { text: 'Created late.', is_error: false };
		},
	});

	pending.resolve();
	await new Promise((done) => setImmediate(done));
	expect(child?.aborted).toBe(true);
	expect(writes).toBe(0);
});

test('a script cannot start or finish calls after its parent or reply ends', async () => {
	using db = open_database(':memory:');

	const observability = open_observability(db, {
		redact: (text) => text,
	});

	let late: (() => void) | undefined;

	const model = observe_model(
		{
			async reply(input) {
				const call = { name: 'codemode', call_id: 'c' };
				input.on_event({ type: 'tool_start', ...call });
				const trace = input.trace_script!('c');
				const finish = trace('read');
				input.on_event({
					type: 'tool_end',
					...call,
					started_at: 1,
					ended_at: 2,
					result_bytes: 0,
					is_error: false,
				});
				late = () => {
					finish?.(false);
					trace('list');
				};

				late();
			},
		},
		{ observability },
		scope,
	);

	await model.reply({ signal, messages: [], on_event() {} });
	late?.();
	expect(
		observability.trace(session()).events.map((event) => event.name),
	).toEqual(['codemode', 'read', 'codemode']);
});
