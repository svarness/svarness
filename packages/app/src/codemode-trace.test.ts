import { Conversation, loaded_skills } from '@svarness/core';
import type { ReplyEvent, WorkspaceTools } from '@svarness/domain';
import { temp_folder } from '@svarness/domain/testing';
import {
	codemode_sessions,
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
	open_observability_database,
} from '@svarness/store';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';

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
	using db = open_observability_database(':memory:');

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
	using db = open_observability_database(':memory:');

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
	using db = open_observability_database(':memory:');

	const observability = open_observability(db, {
		redact: (text) => text,
	});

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
	const usage = observability.usage('/w', session());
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

test('a script cannot start or finish calls after its parent or reply ends', async () => {
	using db = open_observability_database(':memory:');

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
