/**
 * Behaviour tests for the Mistral Conversations adapter.
 *
 * Everything runs offline: each test injects a `fetch` that returns a
 * synthetic SSE body and records the request it was given. No sockets, no
 * provider keys, no live endpoints.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import { adapter_runner, fake_client } from './adapter-fixtures.ts';
import { assert_text_stream } from './fixtures.ts';
import { mistral } from './mistral.ts';
import { make_stream } from './stream.ts';
import type { Context, JsonObject, Model } from './types.ts';
import { wire_object, type WireObject } from './wire-values.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const base_model: Model = {
	id: 'mistral-large-latest',
	name: 'Mistral Large',
	api: 'mistral-conversations',
	provider: 'mistral',
	baseUrl: 'https://api.mistral.ai',
	input: ['text', 'image'],
	cost: { input: 2, output: 6, cacheRead: 0.2, cacheWrite: 0 },
	reasoning: true,
	thinkingLevelMap: { low: 'low', high: 'high' },
	contextWindow: 131_072,
	maxTokens: 8192,
};

const text_model: Model = {
	...base_model,
	id: 'codestral-2508',
	name: 'Codestral 25.08',
	reasoning: false,
	thinkingLevelMap: undefined,
	input: ['text'],
};

const context: Context = {
	messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
};

const run = adapter_runner(mistral, base_model, 'test-key');

/** One serialized chat-completion chunk as an SSE frame. */
function data_frame(payload: JsonObject): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

function chat_frame(
	delta: JsonObject,
	extra: JsonObject = {},
): string {
	return data_frame({
		id: 'cmpl-test',
		choices: [{ index: 0, delta, finish_reason: null }],
		...extra,
	});
}

function finish_frame(reason: string, usage?: JsonObject): string {
	const frame: JsonObject = {
		id: 'cmpl-test',
		choices: [{ index: 0, delta: {}, finish_reason: reason }],
	};

	if (usage !== undefined) frame.usage = usage;

	return data_frame(frame);
}

/** The reply streamed for one reply, reached the way the runtime reaches it. */
function stream_of(chunks: string[]) {
	const client = fake_client(chunks);

	return make_stream(base_model, (emit) =>
		mistral(
			base_model,
			context,
			{ apiKey: 'test-key', fetch: client.fetch_function },
			emit,
		),
	);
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

/** The assistant turn Mistral is sent back, as this adapter writes it. */
const sent_assistant = v.looseObject({
	tool_calls: v.array(v.looseObject({ id: v.string() })),
});

/** The tool result message Mistral is sent back. */
const sent_tool = v.looseObject({
	tool_call_id: v.string(),
	name: v.string(),
	content: v.unknown(),
});

/** One function tool as Mistral receives it. */
const sent_tool_definition = v.looseObject({
	type: v.string(),
	function: v.looseObject({
		name: v.string(),
		strict: v.boolean(),
		parameters: v.looseObject({ type: v.string() }),
	}),
});

// ---------------------------------------------------------------------------
// Text and thinking
// ---------------------------------------------------------------------------

void test('mistral streams text and thinking blocks with usage', async () => {
	const chunks = [
		chat_frame({
			content: [
				{
					type: 'thinking',
					thinking: [{ type: 'text', text: 'Pondering. ' }],
				},
			],
		}),
		chat_frame({
			content: [
				{
					type: 'thinking',
					thinking: [{ type: 'text', text: 'Still.' }],
				},
			],
		}),
		chat_frame({ content: [] }),
		chat_frame({ content: 'Hello' }),
		chat_frame({ content: ' world' }),
		finish_frame('stop', {
			prompt_tokens: 10,
			completion_tokens: 4,
			total_tokens: 14,
			prompt_tokens_details: { cached_tokens: 3 },
		}),
		'data: [DONE]\n\n',
	];

	const { reply, events, requests } = await run(context, chunks);

	assert.equal(reply.content.length, 2);
	const thinking = reply.content[0];
	assert.equal(thinking.type, 'thinking');

	if (thinking.type === 'thinking')
		assert.equal(thinking.thinking, 'Pondering. Still.');

	const text = reply.content[1];
	assert.equal(text.type, 'text');

	if (text.type === 'text') assert.equal(text.text, 'Hello world');

	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.responseId, 'cmpl-test');
	assert.equal(reply.usage.input, 7);
	assert.equal(reply.usage.output, 4);
	assert.equal(reply.usage.cacheRead, 3);
	assert.equal(reply.usage.cacheWrite, 0);
	assert.equal(reply.usage.totalTokens, 14);
	assert.equal(reply.usage.cost.input, (7 * 2) / 1e6);
	assert.equal(reply.usage.cost.output, (4 * 6) / 1e6);
	assert.equal(reply.usage.cost.cacheRead, (3 * 0.2) / 1e6);

	const types = events.map((event) => event.type);
	assert.deepEqual(types, [
		'thinking_start',
		'thinking_delta',
		'thinking_delta',
		'thinking_end',
		'text_start',
		'text_delta',
		'text_delta',
		'text_end',
	]);

	assert.equal(requests.length, 1);
	const [request] = requests;

	assert.equal(
		request.url,
		'https://api.mistral.ai/v1/chat/completions',
	);
	assert.equal(
		request.headers.get('authorization'),
		'Bearer test-key',
	);
	assert.deepEqual(request.body.messages, [
		{ role: 'user', content: 'Hi' },
	]);
	assert.equal(request.body.model, 'mistral-large-latest');
	assert.equal(request.body.stream, true);
	assert.equal(request.body.max_tokens, 8192);
});

void test('mistral report is reachable through make_stream', async () => {
	const stream = stream_of([
		chat_frame({ content: 'ok' }),
		finish_frame('stop'),
	]);

	await assert_text_stream(stream);
});

void test('mistral maps tool_calls and parses tool arguments', async () => {
	const chunks = [
		chat_frame({
			tool_calls: [
				{
					id: 'call_abc',
					index: 0,
					function: { name: 'get_weather', arguments: '{"city":' },
				},
			],
		}),
		chat_frame({
			tool_calls: [{ index: 0, function: { arguments: '"Paris"}' } }],
		}),
		finish_frame('tool_calls'),
		'data: [DONE]\n\n',
	];

	const { reply, events } = await run(context, chunks);

	assert.equal(reply.stopReason, 'toolUse');
	assert.equal(reply.content.length, 1);
	const call = reply.content[0];
	assert.equal(call.type, 'toolCall');

	if (call.type !== 'toolCall') return;

	assert.equal(call.id, 'call_abc');
	assert.equal(call.name, 'get_weather');
	assert.deepEqual(call.arguments, { city: 'Paris' });
	assert.equal(call.argumentsError, undefined);

	const end = events.find((event) => event.type === 'toolcall_end');
	assert.ok(end);

	if (end.type === 'toolcall_end')
		assert.deepEqual(end.toolCall.arguments, { city: 'Paris' });
});

void test('mistral keeps tool call ids stable when replaying another provider turn', async () => {
	const replay: Context = {
		messages: [
			{ role: 'user', content: 'weather?', timestamp: 1 },
			{
				role: 'assistant',
				content: [
					{
						type: 'toolCall',
						id: 'call_0123456789abcdef',
						name: 'get_weather',
						arguments: { city: 'Paris' },
					},
				],
				api: 'openai-completions',
				provider: 'openai',
				model: 'gpt-5',
				usage: {
					input: 1,
					output: 1,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 2,
					cost: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						total: 0,
					},
				},
				stopReason: 'toolUse',
				timestamp: 2,
			},
			{
				role: 'toolResult',
				toolCallId: 'call_0123456789abcdef',
				toolName: 'get_weather',
				content: [{ type: 'text', text: '18C' }],
				isError: false,
				timestamp: 3,
			},
		],
	};

	const { requests } = await run(replay, [
		chat_frame({ content: 'ok' }),
		finish_frame('stop'),
	]);

	const messages = wire_list(requests[0].body.messages, 'messages');

	const assistant = v.parse(
		sent_assistant,
		messages.find((message) => message.role === 'assistant'),
	);

	const tool = v.parse(
		sent_tool,
		messages.find((message) => message.role === 'tool'),
	);

	assert.match(assistant.tool_calls[0].id, /^[a-zA-Z0-9]{9}$/);
	assert.equal(assistant.tool_calls[0].id, tool.tool_call_id);
	assert.equal(tool.name, 'get_weather');
	assert.deepEqual(tool.content, [{ type: 'text', text: '18C' }]);
});

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

void test('mistral sends tools, reasoning effort, sampling and prompt cache fields', async () => {
	const request_context: Context = {
		systemPrompt: 'Be brief.',
		tools: [
			{
				name: 'get_weather',
				description: 'Weather lookup',
				parameters: {
					type: 'object',
					properties: { city: { type: 'string' } },
					required: ['city'],
				},
			},
		],
		messages: [
			{
				role: 'system',
				content: 'Mid-conversation note.',
				timestamp: 0,
			},
			{ role: 'user', content: 'Hi', timestamp: 1 },
		],
	};

	const { requests } = await run(
		request_context,
		[chat_frame({ content: 'ok' }), finish_frame('stop')],
		{
			temperature: 0.2,
			maxTokens: 100,
			reasoning: 'high',
			toolChoice: 'auto',
			sessionId: 'sess-1',
			cacheRetention: 'short',
		},
	);

	const [request] = requests;
	const body = request.body;

	assert.equal(
		request.url,
		'https://api.mistral.ai/v1/chat/completions',
	);
	assert.equal(body.temperature, 0.2);
	assert.equal(body.max_tokens, 100);
	assert.equal(body.reasoning_effort, 'high');
	assert.equal(body.tool_choice, 'auto');
	assert.equal(body.prompt_cache_key, 'sess-1');
	assert.equal(request.headers.get('x-affinity'), 'sess-1');
	assert.equal(
		request.headers.get('content-type'),
		'application/json',
	);

	const messages = wire_list(body.messages, 'messages');
	assert.equal(messages[0].role, 'system');
	assert.equal(messages[0].content, 'Be brief.');
	assert.equal(messages[1].role, 'system');
	assert.equal(messages[1].content, 'Mid-conversation note.');
	assert.equal(messages[2].role, 'user');

	const tools = v.parse(v.array(sent_tool_definition), body.tools);

	assert.equal(tools.length, 1);
	assert.equal(tools[0].type, 'function');
	assert.equal(tools[0].function.name, 'get_weather');
	assert.equal(tools[0].function.strict, false);
	assert.equal(tools[0].function.parameters.type, 'object');
});

void test('mistral omits prompt caching when retention is none', async () => {
	const { requests } = await run(
		context,
		[chat_frame({ content: 'ok' }), finish_frame('stop')],
		{ sessionId: 'sess-1', cacheRetention: 'none' },
	);

	assert.equal(requests[0].body.prompt_cache_key, undefined);
	assert.equal(requests[0].headers.get('x-affinity'), null);
});

void test('mistral appends the endpoint below a base URL path', async () => {
	const { requests } = await run(
		context,
		[chat_frame({ content: 'ok' }), finish_frame('stop')],
		{ model: { ...base_model, baseUrl: 'https://example.test/api' } },
	);

	assert.equal(
		requests[0].url,
		'https://example.test/api/v1/chat/completions',
	);
});

void test('mistral downgrades images for a text-only model', async () => {
	const image_context: Context = {
		messages: [
			{
				role: 'user',
				content: [
					{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
				],
				timestamp: 1,
			},
		],
	};

	const { requests } = await run(
		image_context,
		[chat_frame({ content: 'ok' }), finish_frame('stop')],
		{ model: text_model },
	);

	assert.deepEqual(requests[0].body.messages, [
		{
			role: 'user',
			content: [
				{
					type: 'text',
					text: '(image omitted: model does not support images)',
				},
			],
		},
	]);
});

void test('mistral reports an image to a model that accepts it', async () => {
	const image_context: Context = {
		messages: [
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'What is this?' },
					{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
				],
				timestamp: 1,
			},
		],
	};

	const { requests } = await run(image_context, [
		chat_frame({ content: 'ok' }),
		finish_frame('stop'),
	]);

	const messages = wire_list(requests[0].body.messages, 'messages');

	assert.deepEqual(messages[0].content, [
		{ type: 'text', text: 'What is this?' },
		{ type: 'image_url', image_url: 'data:image/png;base64,AAAA' },
	]);
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

void test('mistral requires an api key', async () => {
	await assert.rejects(
		mistral(
			base_model,
			context,
			{ fetch: fake_client([]).fetch_function },
			() => {},
		),
		/No API key for provider: mistral/,
	);
});

void test('mistral fails when the stream has no finish reason', async () => {
	await assert.rejects(
		run(context, [chat_frame({ content: 'partial' })]),
		/ended without a finish reason/,
	);
});

void test('mistral surfaces an HTTP error', async () => {
	await assert.rejects(
		run(
			context,
			() =>
				new Response(JSON.stringify({ message: 'bad request' }), {
					status: 400,
					headers: { 'content-type': 'application/json' },
				}),
		),
		/HTTP 400: bad request/,
	);
});

void test('mistral fails on a malformed event', async () => {
	await assert.rejects(
		run(context, ['data: not-json\n\n']),
		/Malformed Mistral stream event/,
	);
});

void test('mistral maps a length stop reason', async () => {
	const { reply } = await run(context, [
		chat_frame({ content: 'cut' }),
		finish_frame('length'),
	]);

	assert.equal(reply.stopReason, 'length');
	assert.equal(reply.rawStopReason, 'length');
});
