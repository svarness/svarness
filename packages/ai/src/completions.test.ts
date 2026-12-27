/**
 * Behaviour tests for the OpenAI Chat Completions adapter.
 *
 * Everything runs offline: each test injects a `fetch` that returns a
 * synthetic SSE body and records the request it was given. No sockets, no
 * provider keys, no live endpoints.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import {
	adapter_runner,
	assert_city_calls,
} from './adapter-fixtures.ts';
import { completions } from './completions.ts';
import type {
	AssistantMessage,
	Context,
	ImageContent,
	JsonObject,
	Model,
	TextContent,
} from './types.ts';
import {
	is_boolean,
	is_object,
	wire_object,
	text_of as wire_text,
	type WireObject,
} from './wire-values.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const base_model: Model = {
	id: 'gpt-4o',
	name: 'GPT-4o',
	api: 'openai-completions',
	provider: 'openai',
	baseUrl: 'https://api.openai.com/v1',
	input: ['text', 'image'],
	cost: { input: 1, output: 2, cacheRead: 0.25, cacheWrite: 0.5 },
	reasoning: false,
	contextWindow: 128000,
	maxTokens: 4096,
};

function model_with(overrides: Partial<Model>): Model {
	return { ...base_model, ...overrides };
}

const deepseek_model = model_with({
	id: 'deepseek-v4',
	provider: 'deepseek',
	baseUrl: 'https://api.deepseek.com',
	reasoning: true,
	thinkingLevelMap: { low: 'low', high: 'high' },
});

const zai_model = model_with({
	id: 'glm-4.6',
	provider: 'zai',
	baseUrl: 'https://api.z.ai/api/paas/v4',
	reasoning: true,
});

const openrouter_model = model_with({
	id: 'moonshotai/kimi-k2',
	provider: 'openrouter',
	baseUrl: 'https://openrouter.ai/api/v1',
	reasoning: true,
});

function frame(payload: JsonObject): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

function delta_frame(
	delta: JsonObject,
	extra: JsonObject = {},
): string {
	return frame({
		id: 'chatcmpl-test',
		object: 'chat.completion.chunk',
		model: 'gpt-4o',
		choices: [{ index: 0, delta, finish_reason: null }],
		...extra,
	});
}

function finish_frame(
	reason: string,
	extra: JsonObject = {},
): string {
	return frame({
		id: 'chatcmpl-test',
		object: 'chat.completion.chunk',
		model: 'gpt-4o',
		choices: [{ index: 0, delta: {}, finish_reason: reason }],
		...extra,
	});
}

const done_frame = 'data: [DONE]\n\n';

const run = adapter_runner(completions, base_model, 'sk-test');

function user(
	content: string | (TextContent | ImageContent)[],
): Context {
	return { messages: [{ role: 'user', content, timestamp: 0 }] };
}

function approx(actual: number, expected: number): void {
	assert.ok(
		Math.abs(actual - expected) < 1e-9,
		`${actual} is not within 1e-9 of ${expected}`,
	);
}

function text_of(message: AssistantMessage): string {
	return message.content
		.filter((block) => block.type === 'text')
		.map((block) => block.text)
		.join('');
}

/** Read a request member the adapter wrote as a list of JSON objects. */
function wire_list<T>(value: T, label: string): WireObject[] {
	const parsed = v.safeParse(v.array(wire_object), value);

	assert.ok(
		parsed.success,
		`the request ${label} should be a list of objects`,
	);

	return parsed.output;
}

// ---------------------------------------------------------------------------
// Request conversion
// ---------------------------------------------------------------------------

void test('sends the prompt, tools and stream flags in the Chat Completions shape', async () => {
	const { requests, reply, events } = await run(
		{
			systemPrompt: 'you are terse',
			messages: [{ role: 'user', content: 'hello', timestamp: 0 }],
			tools: [
				{
					name: 'lookup',
					description: 'Look up a city',
					parameters: {
						type: 'object',
						properties: { city: { type: 'string' } },
						required: ['city'],
					},
				},
			],
		},
		[
			delta_frame({ content: 'hi' }),
			finish_frame('stop'),
			done_frame,
		],
		{ maxTokens: 2048, temperature: 0.2, toolChoice: 'auto' },
	);

	const request = requests[0];

	assert.equal(
		request.url,
		'https://api.openai.com/v1/chat/completions',
	);
	assert.equal(
		request.headers.get('authorization'),
		'Bearer sk-test',
	);
	assert.equal(request.headers.get('accept'), 'text/event-stream');

	assert.equal(request.body.model, 'gpt-4o');
	assert.deepEqual(request.body.messages, [
		{ role: 'system', content: 'you are terse' },
		{ role: 'user', content: 'hello' },
	]);
	assert.equal(request.body.stream, true);
	assert.deepEqual(request.body.stream_options, {
		include_usage: true,
	});
	assert.equal(request.body.store, false);
	assert.equal(request.body.max_completion_tokens, 2048);
	assert.equal(request.body.temperature, 0.2);
	assert.equal(request.body.tool_choice, 'auto');
	assert.deepEqual(request.body.tools, [
		{
			type: 'function',
			function: {
				name: 'lookup',
				description: 'Look up a city',
				parameters: {
					type: 'object',
					properties: { city: { type: 'string' } },
					required: ['city'],
				},
			},
		},
	]);

	assert.equal(text_of(reply), 'hi');
	assert.equal(reply.stopReason, 'stop');
	// `make_stream` owns start/done/error; an adapter never emits them.
	assert.equal(
		events.some(
			(event) =>
				event.type === 'start' ||
				event.type === 'done' ||
				event.type === 'error',
		),
		false,
	);
});

void test('sends a strict flag only where the catalog says the host accepts one', async () => {
	const tool = {
		name: 'lookup',
		description: 'Look up a city',
		parameters: { type: 'object', properties: {} },
		constrainedSampling: {
			type: 'json_schema',
			strict: 'prefer',
		} as const,
	};

	const frames = [finish_frame('stop'), done_frame];

	const strict_host = await run(
		{ messages: [], tools: [tool] },
		frames,
		{
			model: model_with({ compat: { supportsStrictMode: true } }),
		},
	);

	const plain_host = await run(
		{ messages: [], tools: [tool] },
		frames,
	);

	const required = await run(
		{
			messages: [],
			tools: [
				{
					...tool,
					constrainedSampling: {
						type: 'json_schema',
						strict: 'require',
					},
				},
			],
		},
		frames,
		{ model: model_with({ compat: { supportsStrictMode: true } }) },
	);

	const strict_tool = (body: JsonObject): boolean | undefined => {
		const tool = wire_list(body.tools, 'tools')[0];
		const fn = tool?.function;

		return is_object(fn) && is_boolean(fn.strict)
			? fn.strict
			: undefined;
	};

	assert.equal(strict_tool(strict_host.requests[0].body), true);
	assert.equal(strict_tool(required.requests[0].body), true);
	assert.equal(strict_tool(plain_host.requests[0].body), undefined);
});

void test('only strict declarations turn optional nulls back into omissions', async () => {
	const tool = {
		name: 'list',
		description: 'List entries',
		parameters: {
			type: 'object',
			properties: { path: { type: 'string' } },
			additionalProperties: false,
		},
		constrainedSampling: {
			type: 'json_schema',
			strict: 'prefer',
		} as const,
	};

	const open = {
		...tool,
		name: 'open',
		parameters: { ...tool.parameters, additionalProperties: true },
	};

	const { requests, reply } = await run(
		{ messages: [], tools: [tool, open] },
		[
			delta_frame({
				tool_calls: [tool, open].map(({ name }, index) => ({
					index,
					id: 'call_' + index,
					type: 'function',
					function: { name, arguments: '{"path":null}' },
				})),
			}),
			finish_frame('tool_calls'),
			done_frame,
		],
		{ model: model_with({ compat: { supportsStrictMode: true } }) },
	);

	const [, plain] = wire_list(requests[0].body.tools, 'tools');
	assert.deepEqual(plain.function, {
		name: open.name,
		description: open.description,
		parameters: open.parameters,
		strict: false,
	});
	assert.deepEqual(
		reply.content
			.filter((c) => c.type === 'toolCall')
			.map((c) => c.arguments),
		[{}, { path: null }],
	);
});

void test('keys the prompt cache for OpenAI and enables 24h retention on request', async () => {
	const frames = [finish_frame('stop'), done_frame];

	const openai = await run(user('hello'), frames, {
		sessionId: 'session-1',
		cacheRetention: 'long',
	});

	assert.equal(openai.requests[0].body.prompt_cache_key, 'session-1');
	assert.equal(openai.requests[0].body.prompt_cache_retention, '24h');

	const off = await run(user('hello'), frames, {
		sessionId: 'session-1',
		cacheRetention: 'none',
	});

	assert.equal(off.requests[0].body.prompt_cache_key, undefined);
	assert.equal(
		off.requests[0].body.prompt_cache_retention,
		undefined,
	);

	const openrouter = await run(user('hello'), frames, {
		model: openrouter_model,
		sessionId: 'session-1',
	});

	assert.equal(
		openrouter.requests[0].headers.get('x-session-id'),
		'session-1',
	);
	assert.equal(
		openrouter.requests[0].body.prompt_cache_key,
		undefined,
	);
});

void test('clamps a long prompt cache key to the OpenAI limit', async () => {
	const { requests } = await run(
		user('hello'),
		[finish_frame('stop'), done_frame],
		{
			sessionId: 'x'.repeat(100),
		},
	);

	assert.equal(
		wire_text(requests[0].body.prompt_cache_key)?.length,
		64,
	);
});

void test('uses the max_tokens field and the thinking format each host documents', async () => {
	const frames = [finish_frame('stop'), done_frame];

	const deepseek = await run(user('hello'), frames, {
		model: deepseek_model,
		reasoning: 'medium',
		maxTokens: 4000,
	});

	assert.equal(deepseek.requests[0].body.max_tokens, 4000);
	assert.equal(
		deepseek.requests[0].body.max_completion_tokens,
		undefined,
	);
	assert.deepEqual(deepseek.requests[0].body.thinking, {
		type: 'enabled',
	});
	assert.equal(deepseek.requests[0].body.reasoning_effort, 'medium');

	// A request without a reasoning level is off, which the deepseek format spells out.
	const deepseek_off = await run(user('hello'), frames, {
		model: deepseek_model,
	});

	assert.deepEqual(deepseek_off.requests[0].body.thinking, {
		type: 'disabled',
	});
	assert.equal(
		deepseek_off.requests[0].body.reasoning_effort,
		undefined,
	);

	const zai = await run(user('hello'), frames, {
		model: zai_model,
		reasoning: 'high',
	});

	assert.deepEqual(zai.requests[0].body.thinking, {
		type: 'enabled',
		clear_thinking: false,
	});
	assert.equal(zai.requests[0].body.reasoning_effort, undefined);

	const openrouter = await run(user('hello'), frames, {
		model: openrouter_model,
		reasoning: 'high',
	});

	assert.deepEqual(openrouter.requests[0].body.reasoning, {
		effort: 'high',
	});
	assert.equal(
		openrouter.requests[0].body.max_completion_tokens,
		undefined,
	);
});

void test('marks Anthropic prompt-cache anchors on an OpenRouter Anthropic route', async () => {
	const anthropic_route = model_with({
		id: 'anthropic/claude-sonnet-4.5',
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
	});

	const { requests } = await run(
		{
			systemPrompt: 'be brief',
			messages: [{ role: 'user', content: 'hello', timestamp: 0 }],
			tools: [
				{
					name: 'lookup',
					description: 'Look',
					parameters: { type: 'object', properties: {} },
				},
			],
		},
		[finish_frame('stop'), done_frame],
		{ model: anthropic_route, cacheRetention: 'long' },
	);

	const body = requests[0].body;

	const messages = wire_list(body.messages, 'messages');
	const tools = wire_list(body.tools, 'tools');
	const anchor = { type: 'ephemeral', ttl: '1h' };

	assert.deepEqual(messages[0].content, [
		{ type: 'text', text: 'be brief', cache_control: anchor },
	]);
	assert.deepEqual(messages[1].content, [
		{ type: 'text', text: 'hello', cache_control: anchor },
	]);
	assert.deepEqual(tools[0].cache_control, anchor);
});

void test('sends tools a system message declares, the shape normalize_context produces', async () => {
	const tool = {
		name: 'lookup',
		description: 'Look up a city',
		parameters: { type: 'object', properties: {} },
	};

	const declared = {
		role: 'system' as const,
		content: 'you are terse',
		timestamp: 0,
		toolsAdded: [tool],
	};

	const leading = await run(
		{
			messages: [
				declared,
				{ role: 'user', content: 'hello', timestamp: 0 },
			],
		},
		[finish_frame('stop'), done_frame],
	);

	assert.deepEqual(leading.requests[0].body.tools, [
		{
			type: 'function',
			function: {
				name: 'lookup',
				description: 'Look up a city',
				parameters: tool.parameters,
			},
		},
	]);
	assert.deepEqual(
		wire_list(leading.requests[0].body.messages, 'messages')[0],
		{
			role: 'system',
			content: 'you are terse',
		},
	);

	const later = {
		role: 'system' as const,
		content: 'more tools',
		timestamp: 0,
		toolsAdded: [
			{
				...tool,
				name: 'other',
			},
		],
	};

	const mid_conversation = await run(
		{
			messages: [
				declared,
				{ role: 'user', content: 'hello', timestamp: 0 },
				later,
			],
		},
		[finish_frame('stop'), done_frame],
		{
			model: model_with({
				compat: { supportsMidConvoToolAdditions: true },
			}),
		},
	);

	const messages = wire_list(
		mid_conversation.requests[0].body.messages,
		'messages',
	);

	assert.deepEqual(messages[2], {
		role: 'system',
		tools: [
			{
				type: 'function',
				function: {
					name: 'other',
					description: 'Look up a city',
					parameters: tool.parameters,
				},
			},
		],
	});
	assert.deepEqual(messages[3], {
		role: 'system',
		content: 'more tools',
	});
});

// ---------------------------------------------------------------------------
// Streaming
// ---------------------------------------------------------------------------

void test('streams text deltas and accounts for cached and reasoning tokens', async () => {
	const { reply, events } = await run(user('hello'), [
		delta_frame({ content: 'Hello' }),
		delta_frame({ content: ' world' }),
		finish_frame('stop'),
		delta_frame(
			{},
			{
				choices: [],
				usage: {
					prompt_tokens: 120,
					completion_tokens: 40,
					prompt_tokens_details: {
						cached_tokens: 20,
						cache_write_tokens: 10,
					},
					completion_tokens_details: { reasoning_tokens: 8 },
				},
			},
		),
		done_frame,
	]);

	assert.deepEqual(reply.content, [
		{ type: 'text', text: 'Hello world' },
	]);
	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.responseId, 'chatcmpl-test');
	assert.deepEqual(
		events.map((event) => event.type),
		['text_start', 'text_delta', 'text_delta', 'text_end'],
	);
	assert.deepEqual(events[1], {
		type: 'text_delta',
		contentIndex: 0,
		delta: 'Hello',
		partial: reply,
	});

	assert.equal(reply.usage.input, 90);
	assert.equal(reply.usage.output, 40);
	assert.equal(reply.usage.cacheRead, 20);
	assert.equal(reply.usage.cacheWrite, 10);
	assert.equal(reply.usage.reasoning, 8);
	assert.equal(reply.usage.totalTokens, 160);
	approx(reply.usage.cost.input, 90 * 1e-6);
	approx(reply.usage.cost.output, 40 * 2e-6);
	approx(
		reply.usage.cost.total,
		90 * 1e-6 + 40 * 2e-6 + 20 * 0.25e-6 + 10 * 0.5e-6,
	);
});

void test('reads usage from the choice when a host puts it there', async () => {
	const { reply } = await run(user('hello'), [
		frame({
			id: 'chatcmpl-test',
			choices: [
				{
					index: 0,
					delta: { content: 'hi' },
					finish_reason: 'stop',
					usage: { prompt_tokens: 11, completion_tokens: 3 },
				},
			],
		}),
		done_frame,
	]);

	assert.equal(reply.usage.input, 11);
	assert.equal(reply.usage.output, 3);
	assert.equal(reply.usage.totalTokens, 14);
});

void test('assembles tool calls from argument fragments', async () => {
	const { reply, events } = await run(user('hello'), [
		delta_frame({
			tool_calls: [
				{
					index: 0,
					id: 'call_a',
					type: 'function',
					function: { name: 'lookup', arguments: '' },
				},
			],
		}),
		delta_frame({
			tool_calls: [{ index: 0, function: { arguments: '{"city":' } }],
		}),
		delta_frame({
			tool_calls: [{ index: 0, function: { arguments: '"Oslo"}' } }],
		}),
		delta_frame({
			tool_calls: [
				{
					index: 1,
					id: 'call_b',
					type: 'function',
					function: { name: 'lookup', arguments: '{"city":"東京"}' },
				},
			],
		}),
		finish_frame('tool_calls'),
		done_frame,
	]);

	assert_city_calls(reply);
	assert.equal(reply.rawStopReason, 'tool_calls');

	const types = events.map((event) => event.type);
	assert.equal(
		types.filter((type) => type === 'toolcall_start').length,
		2,
	);
	assert.equal(
		types.filter((type) => type === 'toolcall_delta').length,
		3,
	);
	assert.equal(
		types.filter((type) => type === 'toolcall_end').length,
		2,
	);

	const ends = events.filter(
		(event) => event.type === 'toolcall_end',
	);

	assert.deepEqual(ends[0], {
		type: 'toolcall_end',
		contentIndex: 0,
		toolCall: reply.content[0],
		partial: reply,
	});
});

void test('keeps a call whose partial arguments never pipe into valid JSON', async () => {
	const { reply, events } = await run(user('hello'), [
		delta_frame({
			tool_calls: [
				{
					index: 0,
					id: 'call_bad',
					type: 'function',
					function: { name: 'lookup', arguments: '{"city":' },
				},
			],
		}),
		finish_frame('tool_calls'),
		done_frame,
	]);

	assert.equal(reply.content.length, 1);
	const call = reply.content[0];
	assert.equal(call.type, 'toolCall');

	if (call.type !== 'toolCall') return;

	assert.deepEqual(call.arguments, {});
	assert.match(
		String(call.argumentsError),
		/Received arguments:\n\{"city":/,
	);
	assert.deepEqual(
		events.map((event) => event.type),
		['toolcall_start', 'toolcall_delta', 'toolcall_end'],
	);
});

void test('streams reasoning before text and records its replay field', async () => {
	const { reply, events } = await run(user('hello'), [
		delta_frame({ reasoning_content: 'Let me ' }),
		delta_frame({ reasoning_content: 'look.' }),
		delta_frame({ content: 'Hi' }),
		finish_frame('stop'),
		done_frame,
	]);

	assert.deepEqual(reply.content, [
		{
			type: 'thinking',
			thinking: 'Let me look.',
			replay: { kind: 'field', field: 'reasoning_content' },
		},
		{ type: 'text', text: 'Hi' },
	]);
	assert.deepEqual(
		events.map((event) => event.type),
		[
			'thinking_start',
			'thinking_delta',
			'thinking_delta',
			'text_start',
			'text_delta',
			'thinking_end',
			'text_end',
		],
	);
	assert.equal(
		events[1].type === 'thinking_delta' ? events[1].contentIndex : -1,
		0,
	);
});

void test('records OpenRouter reasoning_details as replay metadata', async () => {
	const { reply } = await run(user('hello'), [
		delta_frame({
			reasoning_details: [
				{ type: 'reasoning.text', index: 0, text: 'step ' },
			],
		}),
		delta_frame({
			reasoning_details: [
				{
					type: 'reasoning.text',
					index: 0,
					text: 'two',
					signature: 'sig',
				},
			],
		}),
		delta_frame({ content: 'done' }),
		finish_frame('stop'),
		done_frame,
	]);

	const thinking = reply.content[0];
	assert.equal(thinking.type, 'thinking');

	if (thinking.type !== 'thinking') return;

	// `reasoning_details` is replay metadata; the visible thinking text stays empty.
	assert.equal(thinking.thinking, '');
	assert.deepEqual(thinking.replay, {
		kind: 'details',
		details: [
			{
				type: 'reasoning.text',
				index: 0,
				text: 'step two',
				signature: 'sig',
			},
		],
	});

	const next = await run({ messages: [reply] }, [
		finish_frame('stop'),
		done_frame,
	]);

	assert.deepEqual(
		wire_list(next.requests[0].body.messages, 'messages')[0]
			.reasoning_details,
		thinking.replay.details,
	);
});

void test('maps the provider stop reasons', async () => {
	const length = await run(user('hello'), [
		delta_frame({ content: 'cut' }),
		finish_frame('length'),
		done_frame,
	]);

	assert.equal(length.reply.stopReason, 'length');

	await assert.rejects(
		run(user('hello'), [finish_frame('content_filter'), done_frame]),
		/content_filter/,
	);

	await assert.rejects(
		run(user('hello'), [finish_frame('surprise'), done_frame]),
		/finish_reason: surprise/,
	);
});

void test('rejects a stream that ends without a finish reason, unless the host sends none', async () => {
	await assert.rejects(
		run(user('hello'), [delta_frame({ content: 'hi' }), done_frame]),
		/finish_reason/,
	);

	const no_reason_host = model_with({
		compat: { supportsFinishReason: false },
	});

	const { reply } = await run(
		user('hello'),
		[delta_frame({ content: 'hi' }), done_frame],
		{
			model: no_reason_host,
		},
	);

	assert.equal(reply.stopReason, 'stop');
});

void test('rejects a provider error event with its message', async () => {
	await assert.rejects(
		run(user('hello'), [
			frame({
				error: {
					message: 'provider exploded',
					type: 'server_error',
					code: 500,
				},
			}),
			done_frame,
		]),
		/provider exploded/,
	);
});

void test('surfaces an HTTP failure with its status and message', async () => {
	await assert.rejects(
		run(
			user('hello'),
			() =>
				new Response(
					JSON.stringify({ error: { message: 'bad key' } }),
					{ status: 401 },
				),
		),
		(thrown) => {
			assert.ok(thrown instanceof Error);
			assert.match(thrown.message, /401/);
			assert.match(thrown.message, /bad key/);

			return true;
		},
	);
});

void test('stops reading when the caller aborts', async () => {
	const controller = new AbortController();
	controller.abort();

	await assert.rejects(
		run(
			user('hello'),
			[
				delta_frame({ content: 'hi' }),
				finish_frame('stop'),
				done_frame,
			],
			{
				signal: controller.signal,
			},
		),
	);
});

// ---------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------

function assistant_message(
	overrides: Partial<AssistantMessage>,
): AssistantMessage {
	return {
		role: 'assistant',
		content: [{ type: 'text', text: 'Hi' }],
		api: base_model.api,
		provider: base_model.provider,
		model: base_model.id,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: 'stop',
		timestamp: 0,
		...overrides,
	};
}

void test('replays reasoning on the assistant turn for the same model only', async () => {
	const frames = [finish_frame('stop'), done_frame];

	const thinking = {
		type: 'thinking' as const,
		thinking: 'Let me look.',
		replay: { kind: 'field', field: 'reasoning_content' } as const,
	};

	const same = await run(
		{
			messages: [
				{ role: 'user', content: 'hello', timestamp: 0 },
				assistant_message({
					content: [thinking, { type: 'text', text: 'Hi' }],
				}),
				{ role: 'user', content: 'again', timestamp: 0 },
			],
		},
		frames,
	);

	const replayed = wire_list(
		same.requests[0].body.messages,
		'messages',
	)[1];

	assert.equal(replayed.content, 'Hi');
	assert.equal(replayed.reasoning_content, 'Let me look.');

	const other = await run(
		{
			messages: [
				{ role: 'user', content: 'hello', timestamp: 0 },
				assistant_message({
					model: 'gpt-4.1',
					content: [thinking, { type: 'text', text: 'Hi' }],
				}),
			],
		},
		frames,
	);

	const dropped = wire_list(
		other.requests[0].body.messages,
		'messages',
	)[1];

	assert.equal(dropped.reasoning_content, undefined);
	assert.equal(dropped.content, 'Hi');
});

void test('replays tool calls as JSON arguments and answers orphaned calls', async () => {
	const frames = [finish_frame('stop'), done_frame];

	const { requests } = await run(
		{
			messages: [
				{ role: 'user', content: 'hello', timestamp: 0 },
				assistant_message({
					content: [
						{
							type: 'toolCall',
							id: 'call_a',
							name: 'lookup',
							arguments: { city: 'Oslo' },
						},
					],
					stopReason: 'toolUse',
				}),
			],
		},
		frames,
	);

	const messages = wire_list(requests[0].body.messages, 'messages');

	assert.deepEqual(messages[1].tool_calls, [
		{
			id: 'call_a',
			type: 'function',
			function: { name: 'lookup', arguments: '{"city":"Oslo"}' },
		},
	]);
	assert.deepEqual(messages[2], {
		role: 'tool',
		content: 'No result provided',
		tool_call_id: 'call_a',
	});
});

void test('drops an aborted assistant turn from the replay', async () => {
	const { requests } = await run(
		{
			messages: [
				{ role: 'user', content: 'hello', timestamp: 0 },
				assistant_message({
					content: [
						{
							type: 'toolCall',
							id: 'call_a',
							name: 'lookup',
							arguments: {},
						},
					],
					stopReason: 'aborted',
				}),
				{ role: 'user', content: 'try again', timestamp: 0 },
			],
		},
		[finish_frame('stop'), done_frame],
	);

	assert.deepEqual(requests[0].body.messages, [
		{ role: 'user', content: 'hello' },
		{ role: 'user', content: 'try again' },
	]);
});

void test('sends tool results as tool messages and their images after them', async () => {
	const { requests } = await run(
		{
			messages: [
				{ role: 'user', content: 'hello', timestamp: 0 },
				assistant_message({
					content: [
						{
							type: 'toolCall',
							id: 'call_a',
							name: 'lookup',
							arguments: {},
						},
					],
					stopReason: 'toolUse',
				}),
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [
						{ type: 'text', text: 'ok' },
						{ type: 'image', data: 'AAA', mimeType: 'image/png' },
					],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_frame('stop'), done_frame],
	);

	const messages = wire_list(requests[0].body.messages, 'messages');

	assert.deepEqual(messages[2], {
		role: 'tool',
		content: 'ok',
		tool_call_id: 'call_a',
	});
	assert.deepEqual(messages[3], {
		role: 'user',
		content: [
			{ type: 'text', text: 'Attached image(s) from tool result:' },
			{
				type: 'image_url',
				image_url: { url: 'data:image/png;base64,AAA' },
			},
		],
	});
});

void test('uses a placeholder for a tool result that holds only an image', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [
						{ type: 'image', data: 'AAA', mimeType: 'image/png' },
					],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_frame('stop'), done_frame],
		{ model: model_with({ input: ['text'] }) },
	);

	const messages = wire_list(requests[0].body.messages, 'messages');

	assert.equal(
		messages[0].content,
		'(tool image omitted: model does not support images)',
	);
	assert.equal(JSON.stringify(messages).includes('image_url'), false);
});

void test('sends user images as data URLs and drops them for text-only models', async () => {
	const image = {
		type: 'image' as const,
		data: 'AAA',
		mimeType: 'image/png',
	};

	const frames = [finish_frame('stop'), done_frame];

	const supports = await run(
		user([{ type: 'text', text: 'look' }, image]),
		frames,
	);

	assert.deepEqual(
		wire_list(supports.requests[0].body.messages, 'messages')[0]
			.content,
		[
			{ type: 'text', text: 'look' },
			{
				type: 'image_url',
				image_url: { url: 'data:image/png;base64,AAA' },
			},
		],
	);

	const without = await run(
		user([{ type: 'text', text: 'look' }, image]),
		frames,
		{
			model: model_with({ input: ['text'] }),
		},
	);

	assert.deepEqual(
		wire_list(without.requests[0].body.messages, 'messages')[0]
			.content,
		[
			{ type: 'text', text: 'look' },
			{
				type: 'text',
				text: '(image omitted: model does not support images)',
			},
		],
	);
});

void test('sends a tool-result name when the host requires one', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [{ type: 'text', text: 'ok' }],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_frame('stop'), done_frame],
		{
			model: model_with({ compat: { requiresToolResultName: true } }),
		},
	);

	assert.deepEqual(
		wire_list(requests[0].body.messages, 'messages')[0],
		{
			role: 'tool',
			content: 'ok',
			tool_call_id: 'call_a',
			name: 'lookup',
		},
	);
});
