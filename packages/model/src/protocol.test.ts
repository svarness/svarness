import {
	builtin_models,
	type AssistantMessage,
	type AssistantMessageEvent,
	type Context,
	type ToolCall,
} from '@svarness/ai';
import {
	anchored,
	Conversation,
	model_message,
	read_activity,
	run_change,
	transcript_text,
} from '@svarness/core';
import { memory_writer } from '@svarness/core/testing';
import { directives_prompt } from '@svarness/directives/prompt';
import type {
	ChangeRequest,
	ContextStore,
	ReplyEvent,
	ReplyInput,
	WorkspaceTools,
} from '@svarness/domain';
import { pfm_prompt } from '@svarness/markdown/prompt';
import { rejects } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { compaction_plan } from './compaction.ts';
import { blocked_note } from './images/index.ts';
import { create_live_model } from './index.ts';
import { bind_model, consume_stream, replay } from './protocol.ts';
import { default_role, save_role } from './role-file.ts';
import {
	assistant_message as answering,
	model_info,
	tool_call,
	tool_reply,
} from './test/tool-reply.ts';

const answer = answering('Hello!');
const signal = new AbortController().signal;
const ignore = () => {};

const asking = (...calls: ToolCall[]) => answering(calls);

function fixture(): WorkspaceTools {
	return {
		async read(path) {
			if (path === 'README.md')
				return '# Widget\nAn offline fixture.';
			throw new Error('private disk error');
		},
		async list() {
			return 'README.md';
		},
		async codemode() {
			return '2';
		},
	};
}

const texts =
	(sink: (delta: string) => void) => (event: ReplyEvent) => {
		if (event.type === 'text') sink(event.delta);
	};

function input(overrides: Partial<ReplyInput> = {}): ReplyInput {
	return { messages: [], signal, on_event: ignore, ...overrides };
}

test('each reply takes one command snapshot for all its requests and the breakdown', async () => {
	let commands = '';
	const requests: Context[] = [];

	const model = bind_model(
		async (build) => {
			requests.push(build(model_info));

			if (requests.length === 1) {
				commands = '/late-command';

				return asking(tool_call('list', 'list', { path: '.' }));
			}

			return { ...answer, usage: { ...answer.usage, input: 5000 } };
		},
		fixture(),
		() => commands,
	);

	const chat = new Conversation({ model });

	const labels = () =>
		model.breakdown?.(chat.messages)?.parts.map((p) => p.label);

	await chat.send('first');
	expect(requests[0].tools?.map((t) => t.name)).not.toContain(
		'svarness_docs',
	);
	expect(requests[1].systemPrompt).toBe(requests[0].systemPrompt);
	expect(labels()).not.toContain('System prompt: Capabilities');

	await chat.send('second');
	expect(requests[2].systemPrompt).toContain('/late-command');
	expect(requests[2].tools?.map((t) => t.name)).toContain(
		'svarness_docs',
	);
	commands = '';
	expect(labels()).toContain('System prompt: Capabilities');
});

test('each turn replaces only the role, falling back when missing or blank', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-role-'));
	const path = join(dir, 'config', 'role.md');
	const prompts: string[] = [];

	const model = bind_model(
		async (build) => {
			prompts.push(build(model_info).systemPrompt!);

			return answer;
		},
		fixture(),
		undefined,
		undefined,
		() => ({
			cwd: dir,
			home: dir,
			files: [
				{ path: 'AGENTS.md', content: 'Project instructions here.' },
			],
			skills: [],
			warnings: [],
			role_file: path,
		}),
	);

	const turn = () => model.reply(input());

	try {
		await turn();
		save_role(path, 'Review changes.\nBe concise.', true);
		await turn();
		save_role(path, '  \n', false);
		await turn();
		expect(prompts[0]).toStartWith(default_role);
		expect(prompts[1]).toContain('Project instructions here.');
		expect(prompts[1]).toBe(
			prompts[0]!.replace(
				default_role,
				'Review changes.\nBe concise.',
			),
		);
		expect(prompts[2]).toBe(prompts[0]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('replays chat roles in order and delivers only text deltas before the answer completes', async () => {
	const output: string[] = [];
	let request: Context | undefined;

	async function* events(): AsyncGenerator<AssistantMessageEvent> {
		const update = { contentIndex: 0, partial: answer };
		yield { type: 'thinking_delta', delta: 'private', ...update };
		yield { type: 'text_delta', delta: 'Hello', ...update };
		expect(output).toEqual(['Hello']);
		yield { type: 'toolcall_delta', delta: 'private', ...update };
		yield { type: 'text_delta', delta: '!', ...update };
		yield { type: 'text_end', content: 'Hello!', ...update };
		yield { type: 'done', reason: 'stop', message: answer };
	}

	const model = bind_model(async (build, request_signal, on_text) => {
		request = build(model_info);
		expect(request_signal).toBe(signal);

		return consume_stream(events(), request_signal, on_text);
	});

	await model.reply(
		input({
			messages: [
				{ role: 'user', text: 'Hi' },
				{ role: 'assistant', text: 'Hello' },
				{ role: 'user', text: 'Again?' },
			],
			on_event: texts((delta) => output.push(delta)),
		}),
	);
	expect(
		request?.messages.map(({ role, content }) => [role, content]),
	).toEqual([
		['user', 'Hi'],
		['assistant', [{ type: 'text', text: 'Hello' }]],
		['user', 'Again?'],
	]);
	expect(request?.tools).toBeUndefined();
	expect(output).toEqual(['Hello', '!']);
});

test('change tools are offered only with on_change, and route edits and writes to it', async () => {
	const tools = fixture();
	const without = await tool_reply('Hello!', { tools });
	expect(without.requests[0].tools?.map((t) => t.name)).toEqual([
		'read',
		'list',
		'codemode',
	]);

	const changes: ChangeRequest[] = [];

	const {
		requests,
		events,
		tool_results: results,
	} = await tool_reply('Hello!', {
		tools,
		calls: [
			tool_call('e', 'edit_file', {
				path: 'a.ts',
				old_text: 'x',
				new_text: 'y',
			}),
			tool_call('w', 'write_file', { path: 'b.md', contents: '' }),
			tool_call('d', 'write_file', { path: 'c.md', contents: 'z' }),
		],
		async on_change(request) {
			changes.push(request);

			if (request.path === 'a.ts')
				return { text: 'Updated a.ts.', is_error: false };

			if (request.path === 'b.md')
				return { text: 'Created b.md.', is_error: false };

			return {
				text: 'Writing c.md failed: disk full',
				is_error: true,
			};
		},
	});

	const status = events
		.filter((e) => e.type === 'tool_start')
		.map((e) => e.name);

	expect(requests[0].tools?.map((t) => t.name)).toEqual([
		'read',
		'list',
		'codemode',
		'edit_file',
		'write_file',
	]);
	expect(changes).toEqual([
		{ path: 'a.ts', old_text: 'x', new_text: 'y' },
		{ path: 'b.md', contents: '' },
		{ path: 'c.md', contents: 'z' },
	]);
	expect(status).toEqual(['edit_file', 'write_file', 'write_file']);

	expect(
		results.map((m) => [
			m.toolCallId,
			m.isError,
			m.content[0].type === 'text' && m.content[0].text,
		]),
	).toEqual([
		['e', false, 'Updated a.ts.'],
		['w', false, 'Created b.md.'],
		['d', true, 'Writing c.md failed: disk full'],
	]);
});

test('a missing file named Updated report.md is an edit error for the model and telemetry', async () => {
	const { writer } = memory_writer();

	const { results, events } = await tool_reply('Done.', {
		calls: [
			tool_call('e', 'edit_file', {
				path: 'Updated report.md',
				old_text: 'draft',
				new_text: 'final',
			}),
		],
		on_change: (request) =>
			run_change({
				writer,
				request,
				signal,
				reply: { role: 'assistant', text: '' },
			}),
	});

	expect(results).toEqual([
		[
			true,
			'Updated report.md does not exist. Use write_file to create it.',
		],
	]);
	expect(events.find((e) => e.type === 'tool_end')?.is_error).toBe(
		true,
	);
});

test('invalid change arguments become error results without calling on_change', async () => {
	let calls = 0;

	const cases = [
		tool_call('1', 'edit_file', { path: 'a', old_text: 'x' }),
		tool_call('2', 'edit_file', {
			path: 'a',
			old_text: 'x',
			new_text: 1,
		}),
		tool_call('3', 'write_file', {
			path: 'a',
			contents: '',
			extra: '',
		}),
		tool_call('4', 'write_file', { path: '  ', contents: '' }),
		{
			...tool_call('5', 'write_file', { path: 'a', contents: '' }),
			argumentsError: 'sensitive malformed JSON',
		},
	];

	const { tool_results: results } = await tool_reply('Hello!', {
		calls: cases,
		async on_change() {
			calls++;

			return { text: 'Created a.', is_error: false };
		},
	});

	expect(calls).toBe(0);

	expect(results.map((m) => [m.toolCallId, m.isError])).toEqual(
		cases.map((c) => [c.id, true]),
	);
	expect(JSON.stringify(results)).not.toMatch(/sensitive/);
});

test('change tool calls without on_change are not executed', async () => {
	const { requests } = await tool_reply('Hello!', {
		tools: fixture(),
		calls: [
			tool_call('1', 'write_file', { path: 'a', contents: '' }),
		],
	});

	expect(requests[1].messages.at(-1)).toMatchObject({
		role: 'toolResult',
		isError: true,
	});
});

test('text from separate hops is separated by a blank line', async () => {
	const output: string[] = [];
	let requests = 0;

	const model = bind_model(async (_build, _signal, on_text) => {
		requests++;

		if (requests === 1) {
			on_text?.('Looking.');

			return asking(tool_call('1', 'list', { path: '.' }));
		}

		if (requests === 2)
			return asking(tool_call('2', 'list', { path: '.' }));
		on_text?.('Done.');

		return answering('Done.');
	}, fixture());

	await model.reply(
		input({ on_event: texts((t) => output.push(t)) }),
	);
	expect(output.join('')).toBe('Looking.\n\nDone.');
});

test('a failed model request exposes the HTTP status but not the provider response', async () => {
	async function* events(): AsyncGenerator<AssistantMessageEvent> {
		yield {
			type: 'error',
			reason: 'error',
			error: {
				...answer,
				stopReason: 'error',
				http_status: 401,
				errorMessage: 'sensitive provider detail',
			},
		};
	}

	const model = bind_model(async (_, request_signal) =>
		consume_stream(events(), request_signal),
	);

	await rejects(model.reply(input()), {
		message:
			'OpenAI (HTTP 401): Check your API key or sign in again with /login.',
	});
});

test('billing advice is shared across providers without exposing accounts or links', async () => {
	const runtime = builtin_models();

	async function request(
		provider: string,
		status: number,
		error: { message: string; code?: string },
	) {
		const selected = runtime.get_models(provider)[0];

		const model = bind_model(async (build, signal) => {
			const stream = runtime.stream_simple(
				selected,
				build(selected),
				{
					apiKey: 'sk-test',
					maxRetries: 0,
					fetch: async () => Response.json({ error }, { status }),
				},
			);

			return consume_stream(stream, signal);
		});

		return model.reply(input());
	}

	const advice =
		'Check your spending limit, available credit or unpaid invoices.';

	await rejects(
		request('fireworks', 412, {
			message:
				'Account private-name is suspended, possibly due to reaching the monthly spending limit or failure to pay past invoices. Please go to https://untrusted.invalid.',
		}),
		{ message: 'Fireworks (HTTP 412): ' + advice },
	);
	await rejects(
		request('openai', 429, {
			code: 'insufficient_quota',
			message: 'Rate limit for private account',
		}),
		{ message: 'OpenAI (HTTP 429): ' + advice },
	);
	await rejects(
		request('fireworks', 412, {
			message: 'Failed to load private LoRA model.',
		}),
		{ message: 'Fireworks (HTTP 412): Model request failed.' },
	);
});

test('does not expose transport exceptions and preserves aborts before or during streaming', async () => {
	const failing = bind_model(async () => {
		throw new Error('sensitive provider detail');
	});

	await rejects(failing.reply(input()), {
		message: /^Model request failed\.[^.]+\.$/,
	});
	const reason = new Error('Cancelled');
	expect(
		await create_live_model()
			.reply(input({ signal: AbortSignal.abort(reason) }))
			.catch((error) => error),
	).toBe(reason);
	const controller = new AbortController();

	async function* events(): AsyncGenerator<AssistantMessageEvent> {
		for (const delta of ['first', 'late'])
			yield {
				type: 'text_delta',
				delta,
				partial: answer,
				contentIndex: 0,
			};
	}

	const interrupted = bind_model(async (_, request_signal, on_text) =>
		consume_stream(events(), request_signal, on_text),
	);

	const output: string[] = [];
	expect(
		await interrupted
			.reply(
				input({
					signal: controller.signal,
					on_event: texts((delta) => {
						output.push(delta);
						controller.abort(reason);
					}),
				}),
			)
			.catch((error) => error),
	).toBe(reason);
	expect(output).toEqual(['first']);
});

test('rejects incomplete replies', async () => {
	for (const [stop_reason, content] of [
		['toolUse', []],
		['error', []],
		['aborted', []],
		['length', []],
		['stop', [tool_call('1', 'list', { path: '.' })]],
	] as [AssistantMessage['stopReason'], ToolCall[]][]) {
		const model = bind_model(async () => ({
			...answer,
			stopReason: stop_reason,
			content,
		}));

		await rejects(model.reply(input()), {
			message:
				stop_reason === 'length'
					? /output limit/
					: 'Incomplete chat reply.',
		});
	}
});

for (const info of [
	model_info,
	{
		api: 'openai-codex-responses',
		provider: 'openai-codex',
		id: 'test-codex',
	} as const,
]) {
	test(`workspace tools continue a README chat with native ${info.api} messages`, async () => {
		const requests: Context[] = [],
			status: string[] = [],
			output: string[] = [];

		const list = asking(tool_call('a', 'list', { path: '.' }));

		const code =
			"return (await tools.workspace.read({path:'README.md'})).split('\\n').length";

		const read = asking(
			tool_call('b', 'read', { path: 'README.md' }),
			tool_call('c', 'codemode', { code }),
		);

		for (const message of [list, read]) {
			Object.assign(message, {
				api: info.api,
				provider: info.provider,
				model: info.id,
				responseId: 'native-' + message.content.length,
			});
			message.content.unshift({
				type: 'thinking',
				thinking: '',
				signature: 'opaque-signature',
			});
		}

		const files = fixture();

		const model = bind_model(
			async (build, received, stream) => {
				const ctx = build(info);
				requests.push(ctx);
				expect(received).toBe(signal);

				if (requests.length === 1) return list;

				if (requests.length === 2) return read;
				const result = ctx.messages.at(-2);

				if (
					result?.role !== 'toolResult' ||
					result.content[0].type !== 'text'
				)
					throw new Error('Expected README result');
				const markdown = result.content[0].text + '\n\n**Lines:** 2';
				stream?.(markdown);

				return answering(markdown);
			},
			{
				...files,
				async codemode(code_input, received) {
					expect(code_input).toBe(code);
					expect(received).toBe(signal);

					return files.codemode(code_input, received);
				},
			},
		);

		await model.reply(
			input({
				messages: [
					{
						role: 'user',
						text: 'Summarise the README and count its lines.',
					},
				],
				on_event(e) {
					if (e.type === 'text') output.push(e.delta);

					if (e.type === 'tool_start') status.push(e.name);

					if (e.type === 'tool_end' && e.name === 'codemode')
						expect(e.detail).toMatchObject({
							script: code,
							output: '2',
						});
				},
			}),
		);
		expect(status).toEqual(['list', 'read', 'codemode']);
		expect(output.join('')).toBe(
			'# Widget\nAn offline fixture.\n\n**Lines:** 2',
		);
		const [first, second, third] = requests;
		expect(first.tools?.map((t) => t.name)).toEqual([
			'read',
			'list',
			'codemode',
		]);
		expect(second.tools).toEqual(first.tools);
		expect(third.systemPrompt).toBe(first.systemPrompt);
		expect(first.systemPrompt).toContain(pfm_prompt);
		expect(first.systemPrompt).toContain(directives_prompt);
		expect(second.messages[0]).toBe(first.messages[0]);
		expect(second.messages[1]).toBe(list);
		expect(second.messages[2]).toMatchObject({
			role: 'toolResult',
			toolCallId: 'a',
			toolName: 'list',
			isError: false,
			content: [{ type: 'text', text: 'README.md' }],
		});
		expect(third.messages.slice(0, 3)).toEqual(second.messages);
		expect(third.messages[3]).toBe(read);
		expect(third.messages.slice(4)).toMatchObject([
			{
				role: 'toolResult',
				toolCallId: 'b',
				toolName: 'read',
				isError: false,
				content: [{ text: '# Widget\nAn offline fixture.' }],
			},
			{
				role: 'toolResult',
				toolCallId: 'c',
				toolName: 'codemode',
				isError: false,
				content: [{ text: '2' }],
			},
		]);
	});
}

test('bad arguments, unsupported operations and thrown failures are safe tool results', async () => {
	const inputs: string[] = [],
		requests: Context[] = [];

	const cases = [
		{
			...tool_call('1', 'read', { path: 'file' }),
			argumentsError: 'sensitive malformed JSON',
		},
		tool_call('2', 'read', { path: 'file', extra: true }),
		tool_call('3', 'codemode', { code: 3 }),
		tool_call('4', 'list', { path: true }),
		tool_call('5', 'codemode', { code: '  ' }),
		tool_call('6', 'constructor', {}),
		tool_call('7', 'read', { path: 'broken' }),
		tool_call('8', 'read', { path: 'large', offset: -1 }),
	];

	const model = bind_model(
		async (build, _, stream) => {
			requests.push(build(model_info));

			if (requests.length === 1) return asking(...cases);
			stream?.('Could not read it.');

			return answering('Could not read it.');
		},
		{
			...fixture(),
			async read(path) {
				inputs.push(path);

				throw new Error('secret-fixture-not-for-provider');
			},
		},
	);

	const output: string[] = [];
	await model.reply(
		input({ on_event: texts((t) => output.push(t)) }),
	);
	expect(inputs).toEqual(['broken']);
	expect(output).toEqual(['Could not read it.']);

	const results = requests[1].messages.filter(
		(m) => m.role === 'toolResult',
	);

	expect(
		results.map((m) => [m.toolCallId, m.toolName, m.isError]),
	).toEqual(cases.map((c) => [c.id, c.name, true]));
	expect(JSON.stringify(results)).not.toMatch(
		/secret-fixture|sensitive malformed|Error:|\\n {4}at |XXXXXXXX/,
	);
});

test('large batches run in full but ambiguous IDs fail before execution', async () => {
	let count = 0;

	const files = {
		...fixture(),
		async list() {
			count++;

			return 'file';
		},
	};

	const next = (id: string) => tool_call(id, 'list', { path: '.' });

	for (const batch of [[next('a'), next('a')], [next('')]]) {
		const model = bind_model(async () => asking(...batch), files);
		await rejects(model.reply(input()));
		expect(count).toBe(0);
	}

	const calls = Array.from({ length: 65 }, (_, i) => next(String(i)));

	const model = bind_model(
		async () => (count ? answer : asking(...calls)),
		files,
	);

	await model.reply(input());
	expect(count).toBe(calls.length);
});

test('a turn has no tool round limit: it runs until the model answers', async () => {
	let rounds = 0;

	const model = bind_model(async () => {
		rounds++;

		return rounds <= 150
			? asking(tool_call(String(rounds), 'list', { path: '.' }))
			: answer;
	}, fixture());

	await model.reply(input());
	expect(rounds).toBe(151);
});

test('cancellation during a tool prevents remaining tools and another provider request', async () => {
	const controller = new AbortController(),
		reason = new Error('cancelled');

	let requests = 0,
		reads = 0;

	const model = bind_model(
		async () => {
			requests++;

			return asking(
				tool_call('1', 'list', { path: '.' }),
				tool_call('2', 'read', { path: 'file' }),
			);
		},
		{
			...fixture(),
			async list(_, received) {
				expect(received).toBe(controller.signal);
				controller.abort(reason);

				return 'late';
			},
			async read() {
				reads++;

				return 'late';
			},
		},
	);

	expect(
		await model
			.reply(input({ signal: controller.signal }))
			.catch((error) => error),
	).toBe(reason);
	expect(requests).toBe(1);
	expect(reads).toBe(0);
});

test('emits request and tool records with usage and sizes, contents only in the tool detail', async () => {
	const usage = {
		...answer.usage,
		input: 120,
		output: 30,
		cacheRead: 7,
		cacheWrite: 2,
		cost: { ...answer.usage.cost, total: 0.5 },
	};

	const { events } = await tool_reply('done secret-answer', {
		tools: fixture(),
		usage,
		calls: [
			tool_call('t1', 'read', { path: 'README.md' }),
			tool_call('t2', 'read', { path: 'missing' }),
		],
	});

	const reads = events
		.filter((e) => e.type === 'read')
		.map((e) => [e.path, e.failed]);

	const records = events.filter(
		(e) => e.type === 'request' || e.type === 'tool_end',
	);

	expect(reads).toEqual([
		['README.md', false],
		['missing', true],
	]);
	expect(records.map((r) => r.type)).toEqual([
		'request',
		'tool_end',
		'tool_end',
		'request',
	]);
	expect(records[0]).toMatchObject({
		type: 'request',
		provider: 'openai',
		model: 'test',
		stop_reason: 'toolUse',
		input_tokens: 120,
		output_tokens: 30,
		cache_read_tokens: 7,
		cache_write_tokens: 2,
		cost_usd: 0.5,
	});
	expect(records[1]).toMatchObject({
		type: 'tool_end',
		call_id: 't1',
		name: 'read',
		is_error: false,
		result_bytes: '# Widget\nAn offline fixture.'.length,
	});
	expect(records[2]).toMatchObject({ call_id: 't2', is_error: true });

	const json = JSON.stringify(
		records.map((r) =>
			r.type === 'tool_end' ? { ...r, detail: undefined } : r,
		),
	);

	for (const secret of [
		'README.md',
		'missing',
		'Widget',
		'secret-answer',
		'private disk error',
	])
		expect(json).not.toContain(secret);

	expect(records[1]).toMatchObject({
		detail: {
			arguments: '{"path":"README.md"}',
			output: '# Widget\nAn offline fixture.',
		},
	});
	expect(records[2]).toMatchObject({
		detail: { arguments: '{"path":"missing"}' },
	});

	for (const r of records)
		expect(r.ended_at).toBeGreaterThanOrEqual(r.started_at);
});

test('a failed request emits a generic error record and still rethrows', async () => {
	const records: Extract<
		ReplyEvent,
		{ type: 'request' | 'tool_end' }
	>[] = [];

	const model = bind_model(async () => {
		throw new Error('sk-secret provider detail');
	});

	await rejects(
		model.reply(
			input({
				on_event: (e) => {
					if (e.type === 'request' || e.type === 'tool_end')
						records.push(e);
				},
			}),
		),
		/Model request failed/,
	);
	expect(records).toHaveLength(1);
	expect(records[0]).toMatchObject({
		type: 'request',
		error: 'Request failed.',
		input_tokens: 0,
		output_tokens: 0,
		cost_usd: 0,
	});
	expect(JSON.stringify(records)).not.toContain('sk-secret');
});

function memory_context() {
	const captured: { tool: string; summary: string; text: string }[] =
		[];

	let chunks: { ordinal: number; title: string; content: string }[] =
		[];

	const store: ContextStore = {
		capture(input) {
			captured.push(input);

			return { id: 'src1', bytes: 48210, lines: 1203, chunks: 12 };
		},
		search: (query) =>
			query === 'none'
				? []
				: [
						{
							id: 'src1',
							ordinal: 3,
							title: 'Usage',
							snippet: 'run [it]\nnow',
						},
					],
		get: (id, from = 0, to = 1e9) =>
			id === 'src1'
				? chunks.filter((c) => c.ordinal >= from && c.ordinal <= to)
				: [],
	};

	return {
		store,
		captured,
		set_chunks: (value: typeof chunks) => (chunks = value),
	};
}

function run_with(
	calls: ToolCall[],
	context: ContextStore | undefined,
	codemode = async () => 'X'.repeat(40_000),
) {
	return tool_reply('Hello!', {
		calls,
		context,
		tools: { ...fixture(), codemode },
	});
}

test('context tools are offered only when a context store is present', async () => {
	const names: string[][] = [];

	const model = bind_model(async (build) => {
		names.push(build(model_info).tools?.map((t) => t.name) ?? []);

		return answer;
	}, fixture());

	await model.reply(input());
	await model.reply(input({ context: memory_context().store }));
	expect(names[0]).toEqual(['read', 'list', 'codemode']);
	expect(names[1]).toEqual([
		'read',
		'list',
		'codemode',
		'context_search',
		'context_get',
	]);
});

test('a large script result is stored and answered with a receipt and a 2 KiB preview', async () => {
	const { store, captured } = memory_context();

	const { tool_results: results } = await run_with(
		[tool_call('1', 'codemode', { code: 'return data' })],
		store,
	);

	expect(captured).toEqual([
		{
			tool: 'codemode',
			summary: 'codemode',
			text: 'X'.repeat(40_000),
		},
	]);
	const result = results[0];
	expect(result.isError).toBe(false);
	const text = (result.content[0] as { text: string }).text;
	expect(text).toContain(
		'Output of codemode was 48210 bytes (1203 lines), stored as context source src1 in 12 chunks. Use context_search or context_get to retrieve parts.',
	);
	expect(text.split('X').length - 1).toBe(2048);
});

test('the sidecar stores script output only after result hooks have run', async () => {
	const { store, captured } = memory_context();
	const output = 'x'.repeat(20_000);

	const { results } = await tool_reply('Done', {
		context: store,
		calls: [tool_call('script', 'codemode', { code: 'return data' })],
		tools: { ...fixture(), codemode: async () => 'private' + output },
		hooks: {
			after: async (_, result) =>
				result.text.replace('private', 'masked'),
		},
	});

	expect(captured.map((c) => c.text)).toEqual(['masked' + output]);
	expect(results[0][1]).toContain('stored as context source src1');
});

test('blocking images for the model keeps read and extension images local without copying bytes', async () => {
	const requests: Context[] = [];

	const rounds = [
		asking(tool_call('a', 'read', { path: 'plot.png' })),
		asking(tool_call('b', 'gallery', {})),
	];

	const model = bind_model(
		async (build, _signal, stream) => {
			requests.push(build(model_info));
			const round = rounds.shift();

			if (round) return round;
			stream?.('Hello!');

			return answer;
		},
		{
			...fixture(),
			images: () => ({ block: true, resize: false }),
			read_image: async () => ({
				data: 'cGxvdA==',
				mime: 'image/png',
			}),
		},
	);

	const chat = new Conversation({
		model,
		extra_tools: () => [
			{
				name: 'gallery',
				description: 'Show two images',
				parameters: { type: 'object', properties: {} },
				run: async () => ({
					text: '',
					images: [
						{ data: 'b25l', mime: 'image/png' },
						{ data: 'dHdv', mime: 'image/png' },
					],
				}),
			},
		],
	});

	await chat.send('Show the images');
	const reply = chat.messages[1];
	const saved = JSON.stringify(reply);
	const restored = anchored(JSON.parse(saved));

	const sent = JSON.stringify(requests.at(-1)?.messages);
	expect(sent).toContain(blocked_note);

	for (const data of ['cGxvdA==', 'b25l', 'dHdv']) {
		expect(saved.split(data)).toHaveLength(2);
		expect(sent).not.toContain(data);
	}

	expect(model_message(reply).text).toBe('Hello!');
	expect(read_activity(restored, 0)).toMatchObject({
		path: 'plot.png',
	});
	expect(read_activity(restored, 1)).toEqual({
		tool: 'read',
		images: ['cGxvdA=='],
	});
	expect(read_activity(restored, 2)).toEqual({
		tool: 'gallery',
		images: ['b25l', 'dHdv'],
	});
	delete restored.tool_context;
	expect(read_activity(restored, 2)).toBeUndefined();
});

test('extension results store the full post-hook text and keep images and errors in the reply', async () => {
	const { store, captured } = memory_context();
	const text = 'first post\n' + 'x'.repeat(40_000) + '\nnewest post';

	const {
		tool_results: [result],
	} = await tool_reply('Done.', {
		context: store,
		calls: [tool_call('1', 'inbox', {})],
		extra_tools: [
			{
				name: 'inbox',
				description: 'Read mail.',
				parameters: { type: 'object' },
				async run() {
					return {
						text: text + ' private',
						is_error: true,
						images: [{ data: 'abc', mime: 'image/png' }],
					};
				},
			},
		],
		hooks: {
			after: async (_, result) => result.text.replace(' private', ''),
		},
	});

	expect(captured).toEqual([
		{ tool: 'inbox', summary: 'inbox', text },
	]);
	expect(result.isError).toBe(true);
	expect(result.content).toEqual([
		{
			type: 'text',
			text: expect.stringContaining('stored as context source src1'),
		},
		{ type: 'image', data: 'abc', mimeType: 'image/png' },
	]);
});

test('without a context store a large script result keeps its status, start and end', async () => {
	const { tool_results: results } = await run_with(
		[tool_call('1', 'codemode', { code: 'return data' })],
		undefined,
		async () => `first${'X'.repeat(40_000)}last`,
	);

	expect(results[0].isError).toBe(false);
	expect(results[0].content[0]).toMatchObject({
		text: expect.stringMatching(
			/^firstX+\n\[output omitted\]\nX+last$/,
		),
	});
});

test('context_search and context_get validate strictly and return bounded output', async () => {
	const { store, set_chunks } = memory_context();
	set_chunks(
		Array.from({ length: 10 }, (_, i) => ({
			ordinal: i,
			title: `T${i}`,
			content: 'c'.repeat(4000),
		})),
	);

	const calls = [
		tool_call('1', 'context_search', { query: 'it' }),
		tool_call('2', 'context_search', { query: 'none' }),
		tool_call('3', 'context_get', { id: 'src1' }),
		tool_call('4', 'context_get', { id: 'src1', from: 8, to: 9 }),
		tool_call('5', 'context_get', { id: 'src1', from: '1' }),
		tool_call('6', 'context_get', { id: 'src1', from: -1 }),
		tool_call('7', 'context_get', { id: 'src1', from: 1.5 }),
		tool_call('8', 'context_get', { id: 'src1', extra: 1 }),
		tool_call('9', 'context_search', { query: ' ' }),
		tool_call('10', 'context_search', { query: 'a', limit: 3 }),
		tool_call('11', 'context_get', { id: 'missing' }),
	];

	const { tool_results: results } = await run_with(calls, store);

	const text = (i: number) =>
		(results[i].content[0] as { text: string }).text;

	expect(text(0)).toBe('src1 chunk 3 (Usage): run [it] now');
	expect(text(1)).toBe('No matches.');
	expect(results[2].isError).toBe(false);
	expect(text(2).length).toBeLessThanOrEqual(16_384);
	expect(text(2)).toContain('--- chunk 0: T0');
	expect(text(2)).toMatch(
		/\[6 more chunks remain; continue with from=4\]$/,
	);
	expect(text(3)).not.toContain('more chunks remain');
	expect(text(3)).toContain('--- chunk 9: T9');

	for (const i of [4, 5, 6, 7, 8, 9])
		expect(results[i].isError).toBe(true);
	expect(text(10)).toBe('No such source or chunks.');
});

test('context tool calls without a context store are not executed', async () => {
	const { tool_results: results } = await run_with(
		[tool_call('1', 'context_get', { id: 'src1' })],
		undefined,
	);

	expect(results[0].isError).toBe(true);
});

test('tool_start precedes tool_end for each call and carries its id', async () => {
	const { events } = await tool_reply('done', {
		calls: [tool_call('t1', 'read', { path: 'README.md' })],
		tools: fixture(),
	});

	const seen: string[] = [];

	for (const e of events) {
		if (e.type === 'tool_start')
			seen.push(`start ${e.call_id} ${e.name}`);

		if (e.type === 'tool_end') seen.push(`end ${e.call_id}`);

		if (e.type === 'request') seen.push('request');
	}

	expect(seen).toEqual([
		'request',
		'start t1 read',
		'end t1',
		'request',
	]);
});

const image = {
	name: 'a.png',
	mime: 'image/png',
	data: 'A',
	bytes: 1,
};

const text_only = { ...model_info, input: ['text'] };

test('user images become image content, and omitted ones a text note', async () => {
	const {
		requests: [request],
	} = await tool_reply('Hello!', {
		messages: [
			{
				role: 'user',
				text: 'look [Image #1] [Image #2]',
				images: [
					{ ...image, data: 'AAAA', bytes: 3 },
					{
						...image,
						name: 'old.png',
						data: '',
						bytes: 9,
						omitted: true,
					},
				],
			},
		],
	});

	expect(request.messages[0].content).toEqual([
		{
			type: 'text',
			text: 'look [Image #1] [Image #2]\n[image omitted: old.png]',
		},
		{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
	]);
});

test('switching to a text-only model leaves historical images for the adapter to replace', async () => {
	const {
		requests: [request],
	} = await tool_reply('Hello!', {
		model: text_only,
		messages: [
			{ role: 'user', text: 'Look', images: [image] },
			{ role: 'assistant', text: 'A cat.' },
			{ role: 'user', text: 'Translate that to French.' },
		],
	});

	expect(request.messages[0].content).toEqual([
		{ type: 'text', text: 'Look' },
		{ type: 'image', data: image.data, mimeType: image.mime },
	]);
});

test('a model that takes no image input gives a clear error', async () => {
	await rejects(
		tool_reply('Hello!', {
			model: text_only,
			messages: [{ role: 'user', text: 'x', images: [image] }],
		}),
		/does not accept images/,
	);
});

test('blocked images are not sent, even to a model that takes none', async () => {
	const {
		requests: [request],
	} = await tool_reply('Hello!', {
		model: text_only,
		tools: {
			...fixture(),
			images: () => ({ block: true, resize: false }),
		},
		messages: [
			{ role: 'user', text: 'look [Image #1]', images: [image] },
		],
	});

	expect(JSON.stringify(request.messages)).not.toContain('"image"');
	expect(JSON.stringify(request.messages)).toContain(blocked_note);
});

test('thinking deltas go to on_thinking, not the reply text, and hops are separated by a blank line', async () => {
	const update = { contentIndex: 0, partial: answer };
	const seen: string[] = [];
	const thoughts: string[] = [];

	async function* events(): AsyncGenerator<AssistantMessageEvent> {
		yield { type: 'thinking_start', ...update };
		yield { type: 'thinking_delta', delta: 'Let me ', ...update };
		yield { type: 'thinking_delta', delta: 'look.', ...update };
		yield {
			type: 'thinking_end',
			content: 'Let me look.',
			...update,
		};
		yield { type: 'text_delta', delta: 'Hi', ...update };
		yield { type: 'done', reason: 'stop', message: answer };
	}

	await consume_stream(
		events(),
		signal,
		(d) => seen.push(d),
		(d) => thoughts.push(d),
		() => seen.push('thinking ended'),
	);
	expect(seen).toEqual(['thinking ended', 'Hi']);
	expect(thoughts).toEqual(['Let me ', 'look.']);

	let requests = 0;
	const emitted: ReplyEvent[] = [];

	const model = bind_model(
		async (_build, _signal, _on_text, on_thinking) => {
			requests++;
			on_thinking?.(requests === 1 ? 'First.' : 'Second.');

			if (requests === 1)
				return asking(tool_call('1', 'list', { path: '.' }));

			return answering('Done.');
		},
		fixture(),
	);

	await model.reply(input({ on_event: (e) => emitted.push(e) }));
	expect(
		emitted
			.flatMap((e) => (e.type === 'thinking' ? [e.delta] : []))
			.join(''),
	).toBe('First.\n\nSecond.');
});

test('change tool descriptions say nothing of review, rules or policy files', async () => {
	const {
		requests: [request],
	} = await tool_reply('Hello!', {
		tools: fixture(),
		on_change: async () => ({ text: 'Updated a.', is_error: false }),
	});

	const described = request.tools!.filter(
		(t) => t.name === 'edit_file' || t.name === 'write_file',
	);

	expect(described).toHaveLength(2);

	for (const { description } of described)
		expect(description).not.toMatch(
			/review|approv|edit mode|policy|rule|guardrails/i,
		);
	expect(request.systemPrompt).not.toMatch(
		/declined|guardrails|REDACTED|coding rule/,
	);
});

test('a follow-up reuses complete native rounds once, without adding tool payloads to the transcript', async () => {
	const requests: Context[] = [];

	const calls = asking(
		tool_call('a', 'read', { path: 'README.md' }),
		tool_call('b', 'read', { path: 'missing' }),
	);

	calls.content.unshift(
		{ type: 'thinking', thinking: '', signature: 'opaque' },
		{ type: 'text', text: 'Checking.' },
	);

	const model = bind_model(async (build, _signal, stream) => {
		requests.push(build(model_info));

		if (requests.length === 1) {
			stream?.('Checking.');

			return calls;
		}

		stream?.('Done.');

		return {
			...answering('Done.'),
			usage: { ...answer.usage, input: 5000 },
		};
	}, fixture());

	const chat = new Conversation({ model });
	await chat.send('read');
	await chat.send('what did you find?');

	expect(chat.error).toBeUndefined();
	expect(transcript_text(chat.messages[1])).toBe(
		'Checking.\n\nDone.',
	);
	const sent = requests[2].messages;
	expect(sent.slice(1, 4)).toEqual(requests[1].messages.slice(1));
	expect(sent[3]).toMatchObject({
		role: 'toolResult',
		isError: true,
	});
	expect(sent.slice(4).map((m) => m.content)).toEqual([
		[{ type: 'text', text: 'Done.' }],
		'what did you find?',
	]);

	const labels = model
		.breakdown?.(chat.messages)
		?.parts.map((p) => p.label);

	expect(labels).toContain('Tool result: read');
	expect(labels).toContain('Tool calls');

	await chat.rewind(0, { files: false });
	await chat.send('new question');
	expect(requests.at(-1)?.messages).toHaveLength(1);
});

test('a malformed saved result cannot leave an unpaired call in replay', () => {
	const messages = [
		asking(tool_call('a', 'list', { path: '.' })),
		{
			role: 'toolResult',
			toolCallId: 'a',
			toolName: 'list',
			content: [{ type: 'text', text: null }],
		},
	];

	const sent = replay(
		[
			{
				role: 'assistant',
				text: 'Done.',
				tool_context: { messages, text_end: 0 },
			},
		],
		model_info,
	);

	expect(sent.map((m) => m.content)).toEqual([
		[{ type: 'text', text: 'Done.' }],
	]);
});

test('compaction measures tool results, summarises old rounds and keeps recent ones paired', async () => {
	const requests: Context[] = [];
	const tools = fixture();
	tools.read = async (path) => path + 'x'.repeat(4000);

	const model = bind_model(async (build, _signal, stream) => {
		requests.push(build(model_info));

		if (requests.length === 1 || requests.length === 3) {
			const path = requests.length === 1 ? 'old' : 'recent';

			return asking(tool_call(path, 'read', { path }));
		}

		stream?.('Done.');

		return answering('Done.');
	}, tools);

	const summaries: Context['messages'][] = [];

	const chat = new Conversation({
		model: {
			...model,
			plan_compaction: compaction_plan,
			async summarize({ messages }) {
				summaries.push(replay(messages, model_info));

				return { summary: 'Read the old file.', tokens: 5 };
			},
		},
		compaction: () => ({ enabled: false, keep_recent_tokens: 1010 }),
	});

	await chat.send('first');
	await chat.send('second');
	const compacted = await chat.compact();
	expect(compacted?.turns).toBe(1);
	expect(compacted?.tokens_after).toBeGreaterThan(1000);
	expect(summaries[0][2]).toMatchObject({
		role: 'toolResult',
		toolCallId: 'old',
	});
	expect(chat.messages[1].tool_context).toBeUndefined();
	await chat.send('next');
	const sent = requests.at(-1)!.messages;
	expect(sent[0].content).toContain('Read the old file.');
	expect(
		sent
			.filter((m) => m.role === 'toolResult')
			.map((m) => m.toolCallId),
	).toEqual(['recent']);
});

test('Send now continues unfinished work with the completed tool results and the user update', async () => {
	const requests: Context[] = [];
	const waiting = Promise.withResolvers<void>();

	const model = bind_model(async (build, signal) => {
		requests.push(build(model_info));

		if (requests.length === 1)
			return asking(tool_call('r', 'read', { path: 'README.md' }));

		if (requests.length === 2) {
			waiting.resolve();
			await new Promise<void>((resolve) =>
				signal.addEventListener('abort', () => resolve()),
			);
		}

		return answer;
	}, fixture());

	const chat = new Conversation({ model });
	const task = chat.send('Update the README');
	await waiting.promise;
	chat.enqueue('thanks');
	chat.send_now();
	await task;

	expect(requests).toHaveLength(3);
	expect(requests[2].messages).toMatchObject([
		{ role: 'user', content: 'Update the README' },
		{ role: 'assistant' },
		{ role: 'toolResult', toolCallId: 'r' },
		{ role: 'user', content: 'thanks' },
	]);
	expect(requests[2].systemPrompt).toBe(requests[0].systemPrompt);
	expect(requests[2].systemPrompt).toContain('continue the task');
	expect(chat.messages.map((m) => m.text)).not.toContain(
		'_Stopped._',
	);
	await chat.send('New task');
	expect(requests[3].systemPrompt).toBe(requests[0].systemPrompt);
	expect(requests[3].messages.slice(0, 4)).toMatchObject(
		requests[2].messages.map(({ role, content }) => ({
			role,
			content,
		})),
	);
	chat.dispose();
});

test('a steering message joins the turn after the tool results, before the next request', async () => {
	let steered = 0;

	const { requests } = await tool_reply('Hello!', {
		tools: fixture(),
		calls: [tool_call('r', 'read', { path: 'README.md' })],
		messages: [{ role: 'user', text: 'Look around' }],
		steer: () =>
			steered++ ? [] : [{ text: 'Check the tests too', images: [] }],
	});

	expect(requests).toHaveLength(2);
	expect(requests[0].messages.map((m) => m.role)).toEqual(['user']);
	expect(requests[1].messages.map((m) => m.role)).toEqual([
		'user',
		'assistant',
		'toolResult',
		'user',
	]);
	expect(requests[1].messages.at(-1)?.content).toEqual([
		{ type: 'text', text: 'Check the tests too' },
	]);
	expect(steered).toBe(1);
});
