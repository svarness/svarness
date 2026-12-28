/**
 * Behaviour of the Anthropic Messages adapter: request conversion, replay,
 * thinking signatures, tools, caching and usage. Every stream here is a
 * synthetic SSE body handed to a fake fetch, so nothing leaves the process.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import {
	assert_city_calls,
	fake_client,
	type CapturedRequest,
} from './adapter-fixtures.ts';
import { anthropic } from './anthropic.ts';
import { builtin_models } from './runtime.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	ImageContent,
	JsonObject,
	Message,
	Model,
	SimpleStreamOptions,
	Tool,
	ToolCall,
} from './types.ts';
import { wire_object, type WireObject } from './wire-values.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const image: ImageContent = {
	type: 'image',
	data: 'aGVsbG8=',
	mimeType: 'image/png',
};

function claude(overrides: Partial<Model> = {}): Model {
	return {
		id: 'claude-sonnet-5',
		name: 'Claude Sonnet 5',
		api: 'anthropic-messages',
		provider: 'anthropic',
		baseUrl: 'https://api.anthropic.com',
		input: ['text', 'image'],
		cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
		reasoning: true,
		contextWindow: 200000,
		maxTokens: 64000,
		...overrides,
	};
}

function opus_5_6(): Model {
	const model = builtin_models().get_model(
		'anthropic',
		'claude-opus-5-6',
	);

	assert.ok(model);

	return model;
}

function frame(event: string, payload: JsonObject): string {
	return `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
}

function message_start(
	usage: JsonObject = {
		input_tokens: 17,
		output_tokens: 1,
	},
	overrides: JsonObject = {},
): string {
	return frame('message_start', {
		type: 'message_start',
		message: {
			id: 'msg_synth',
			type: 'message',
			role: 'assistant',
			model: 'claude-sonnet-5',
			content: [],
			stop_reason: null,
			usage,
			...overrides,
		},
	});
}

function block_start(
	index: number,
	content_block: JsonObject,
): string {
	return frame('content_block_start', {
		type: 'content_block_start',
		index,
		content_block,
	});
}

function delta(index: number, payload: JsonObject): string {
	return frame('content_block_delta', {
		type: 'content_block_delta',
		index,
		delta: payload,
	});
}

function block_stop(index: number): string {
	return frame('content_block_stop', {
		type: 'content_block_stop',
		index,
	});
}

function message_delta(
	stop_reason: string,
	usage: JsonObject = { output_tokens: 5 },
	extra: JsonObject = {},
): string {
	return frame('message_delta', {
		type: 'message_delta',
		delta: { stop_reason, stop_sequence: null, ...extra },
		usage,
	});
}

const message_stop = frame('message_stop', { type: 'message_stop' });

function end_turn(): string[] {
	return [message_delta('end_turn'), message_stop];
}

interface Run {
	reply: AssistantMessage;
	events: AssistantMessageEvent[];
	captured: CapturedRequest[];
}

async function run(
	frames: string[],
	options: {
		model?: Model;
		context?: Context;
		simple?: SimpleStreamOptions;
		split?: number;
	} = {},
): Promise<Run> {
	const model = options.model ?? claude();
	const client = fake_client(frames, options.split);
	const events: AssistantMessageEvent[] = [];

	const reply = await anthropic(
		model,
		options.context ?? {
			messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
		},
		{
			apiKey: 'test-key',
			maxRetries: 0,
			fetch: client.fetch_function,
			...options.simple,
		},
		(event) => events.push(event),
	);

	return { reply, events, captured: client.requests };
}

function assistant(
	content: AssistantMessage['content'],
	overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
	return {
		role: 'assistant',
		content,
		api: 'anthropic-messages',
		provider: 'anthropic',
		model: 'claude-sonnet-5',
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
		stopReason: 'toolUse',
		timestamp: 0,
		...overrides,
	};
}

function tool(name: string): Tool {
	return {
		name,
		description: 'Look up a city',
		parameters: {
			type: 'object',
			properties: { city: { type: 'string' } },
			required: ['city'],
			additionalProperties: false,
		},
	};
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

/** The reply's first tool call, checked before its members are read. */
function tool_call_of(reply: AssistantMessage): ToolCall {
	const [call] = reply.content;

	assert.ok(
		call?.type === 'toolCall',
		'the reply should hold a tool call',
	);

	return call;
}

// ---------------------------------------------------------------------------
// Stream
// ---------------------------------------------------------------------------

void test('streams text, id and usage of a complete reply', async () => {
	const { reply, events, captured } = await run([
		message_start({
			input_tokens: 17,
			output_tokens: 1,
			cache_read_input_tokens: 4,
			cache_creation_input_tokens: 6,
		}),
		block_start(0, { type: 'text', text: '' }),
		delta(0, { type: 'text_delta', text: 'Hello' }),
		delta(0, { type: 'text_delta', text: ' world' }),
		block_stop(0),
		...end_turn(),
	]);

	assert.equal(
		captured[0]?.url,
		'https://api.anthropic.com/v1/messages',
	);
	assert.equal(captured[0]?.headers.get('x-api-key'), 'test-key');
	assert.equal(
		captured[0]?.headers.get('anthropic-version'),
		'2023-06-01',
	);
	assert.equal(
		captured[0]?.headers.get('accept'),
		'text/event-stream',
	);
	assert.equal(captured[0]?.body.stream, true);
	assert.equal(captured[0]?.body.model, 'claude-sonnet-5');

	assert.deepEqual(reply.content, [
		{ type: 'text', text: 'Hello world' },
	]);
	assert.equal(reply.responseId, 'msg_synth');
	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.rawStopReason, 'end_turn');
	assert.deepEqual(
		events.map((event) => event.type),
		['text_start', 'text_delta', 'text_delta', 'text_end'],
	);

	assert.deepEqual(
		{
			input: reply.usage.input,
			output: reply.usage.output,
			cacheRead: reply.usage.cacheRead,
			cacheWrite: reply.usage.cacheWrite,
			totalTokens: reply.usage.totalTokens,
		},
		{
			input: 17,
			output: 5,
			cacheRead: 4,
			cacheWrite: 6,
			totalTokens: 32,
		},
	);
	assert.equal(
		reply.usage.cost.total,
		Number(
			((17 * 3 + 5 * 15 + 4 * 0.3 + 6 * 3.75) / 1e6).toFixed(15),
		),
	);
});

void test('collects thinking, its signature and the cache write split', async () => {
	const { reply, events } = await run([
		message_start({
			input_tokens: 10,
			output_tokens: 0,
			cache_creation: {
				ephemeral_5m_input_tokens: 2,
				ephemeral_1h_input_tokens: 3,
			},
		}),
		block_start(0, { type: 'thinking', thinking: '' }),
		delta(0, { type: 'thinking_delta', thinking: 'checking' }),
		delta(0, { type: 'thinking_delta', thinking: ' first' }),
		delta(0, { type: 'signature_delta', signature: 'SIG' }),
		block_stop(0),
		block_start(1, { type: 'text', text: '' }),
		delta(1, { type: 'text_delta', text: 'done' }),
		block_stop(1),
		message_delta('end_turn', {
			output_tokens: 5,
			output_tokens_details: { thinking_tokens: 4 },
		}),
		message_stop,
	]);

	assert.deepEqual(reply.content, [
		{
			type: 'thinking',
			thinking: 'checking first',
			signature: 'SIG',
		},
		{ type: 'text', text: 'done' },
	]);
	assert.equal(reply.usage.cacheWrite1h, 3);
	assert.equal(reply.usage.reasoning, 4);
	assert.deepEqual(
		events
			.filter((event) => event.type.startsWith('thinking'))
			.map((event) => event.type),
		[
			'thinking_start',
			'thinking_delta',
			'thinking_delta',
			'thinking_end',
		],
	);
	const end = events.find((event) => event.type === 'thinking_end');
	assert.equal(
		end?.type === 'thinking_end' ? end.content : undefined,
		'checking first',
	);
});

void test('keeps a redacted thinking block opaque', async () => {
	const { reply } = await run([
		message_start(),
		block_start(0, { type: 'redacted_thinking', data: 'OPAQUE' }),
		block_stop(0),
		...end_turn(),
	]);

	assert.deepEqual(reply.content, [
		{
			type: 'thinking',
			thinking: '[Reasoning redacted]',
			signature: 'OPAQUE',
			redacted: true,
		},
	]);
});

void test('assembles tool calls from split argument fragments', async () => {
	const { reply, events, captured } = await run(
		[
			message_start(),
			block_start(0, {
				type: 'tool_use',
				id: 'call_a',
				name: 'lookup',
				input: {},
			}),
			block_start(1, {
				type: 'tool_use',
				id: 'call_b',
				name: 'lookup',
				input: {},
			}),
			delta(0, {
				type: 'input_json_delta',
				partial_json: '{"city":',
			}),
			delta(1, {
				type: 'input_json_delta',
				partial_json: '{"city":"東',
			}),
			delta(0, { type: 'input_json_delta', partial_json: '"Oslo"}' }),
			delta(1, { type: 'input_json_delta', partial_json: '京"}' }),
			block_stop(0),
			block_stop(1),
			message_delta('tool_use'),
			message_stop,
		],
		{
			context: {
				systemPrompt: 'Prompt',
				tools: [tool('lookup')],
				messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
			},
			// Seven-byte chunks split frames and may cut the multibyte city name.
			split: 7,
		},
	);

	assert_city_calls(reply);
	assert.deepEqual(
		events
			.filter((event) => event.type === 'toolcall_end')
			.map((event) => event.type),
		['toolcall_end', 'toolcall_end'],
	);
	assert.deepEqual(captured[0]?.body.tools, [
		{
			name: 'lookup',
			description: 'Look up a city',
			input_schema: {
				type: 'object',
				properties: { city: { type: 'string' } },
				required: ['city'],
				additionalProperties: false,
			},
			eager_input_streaming: true,
			cache_control: { type: 'ephemeral' },
		},
	]);
});

void test('reports unusable tool arguments instead of inventing them', async () => {
	const { reply } = await run([
		message_start(),
		block_start(0, {
			type: 'tool_use',
			id: 'call_bad',
			name: 'lookup',
			input: {},
		}),
		delta(0, { type: 'input_json_delta', partial_json: '{"city":' }),
		block_stop(0),
		message_delta('tool_use'),
		message_stop,
	]);

	const call = tool_call_of(reply);

	assert.deepEqual(call.arguments, {});
	assert.match(
		call.argumentsError ?? '',
		/Received arguments:\n\{"city":/,
	);
});

void test('keeps a non-empty tool input sent on the block start', async () => {
	const { reply } = await run([
		message_start(),
		block_start(0, {
			type: 'tool_use',
			id: 'call_a',
			name: 'lookup',
			input: { city: 'Oslo' },
		}),
		block_stop(0),
		message_delta('tool_use'),
		message_stop,
	]);

	const call = tool_call_of(reply);

	assert.deepEqual(call.arguments, { city: 'Oslo' });
	assert.equal(call.argumentsError, undefined);
});

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

void test('replays the transcript as Anthropic messages with cache breakpoints', async () => {
	const tool_call: ToolCall = {
		type: 'toolCall',
		id: 'call_a',
		name: 'lookup',
		arguments: { city: 'Oslo' },
	};

	const messages: Message[] = [
		{ role: 'user', content: 'hi', timestamp: 0 },
		assistant([
			{
				type: 'thinking',
				thinking: 'plan',
				signature: 'SIG',
			},
			{ type: 'text', text: 'let me look' },
			tool_call,
		]),
		{
			role: 'toolResult',
			toolCallId: 'call_a',
			toolName: 'lookup',
			content: [{ type: 'text', text: 'looked' }, image],
			isError: false,
			timestamp: 1,
		},
		{
			role: 'user',
			content: [{ type: 'text', text: 'what is this' }, image],
			timestamp: 2,
		},
	];

	const { captured } = await run([message_start(), ...end_turn()], {
		context: {
			systemPrompt: 'Prompt',
			tools: [tool('lookup')],
			messages,
		},
		simple: {
			reasoning: 'high',
			maxTokens: 4096,
			cacheRetention: 'none',
		},
	});

	const body = captured[0]?.body;

	assert.deepEqual(body?.system, [{ type: 'text', text: 'Prompt' }]);
	assert.deepEqual(body?.messages, [
		{ role: 'user', content: 'hi' },
		{
			role: 'assistant',
			content: [
				{ type: 'thinking', thinking: 'plan', signature: 'SIG' },
				{ type: 'text', text: 'let me look' },
				{
					type: 'tool_use',
					id: 'call_a',
					name: 'lookup',
					input: { city: 'Oslo' },
				},
			],
		},
		{
			role: 'user',
			content: [
				{
					type: 'tool_result',
					tool_use_id: 'call_a',
					content: [
						{ type: 'text', text: 'looked' },
						{
							type: 'image',
							source: {
								type: 'base64',
								media_type: 'image/png',
								data: 'aGVsbG8=',
							},
						},
					],
					is_error: false,
				},
			],
		},
		{
			role: 'user',
			content: [
				{ type: 'text', text: 'what is this' },
				{
					type: 'image',
					source: {
						type: 'base64',
						media_type: 'image/png',
						data: 'aGVsbG8=',
					},
				},
			],
		},
	]);
	// A budget-based model shares `max_tokens` between thinking and the answer.
	assert.deepEqual(body?.thinking, {
		type: 'enabled',
		budget_tokens: 4096 - 1024,
		display: 'summarized',
	});
	assert.equal(body?.max_tokens, 4096);
});

async function replay_messages(
	messages: Message[],
): Promise<WireObject[]> {
	const { captured } = await run([message_start(), ...end_turn()], {
		context: { messages },
	});

	return wire_list(captured[0]?.body.messages, 'messages');
}

void test('answers an orphaned tool call so the replay stays valid', async () => {
	const messages: Message[] = [
		{ role: 'user', content: 'hi', timestamp: 0 },
		assistant([
			{
				type: 'toolCall',
				id: 'call_orphan',
				name: 'lookup',
				arguments: {},
			},
		]),
		{ role: 'user', content: 'never mind', timestamp: 1 },
	];

	const replay = await replay_messages(messages);

	assert.deepEqual(replay[2], {
		role: 'user',
		content: [
			{
				type: 'tool_result',
				tool_use_id: 'call_orphan',
				content: 'No result provided',
				is_error: true,
			},
		],
	});
});

void test('drops an aborted turn and answers its calls', async () => {
	const messages: Message[] = [
		{ role: 'user', content: 'hi', timestamp: 0 },
		assistant(
			[
				{
					type: 'toolCall',
					id: 'call_x',
					name: 'lookup',
					arguments: {},
				},
			],
			{ stopReason: 'aborted' },
		),
		{ role: 'user', content: 'again', timestamp: 1 },
	];

	const replay = await replay_messages(messages);

	// The incomplete assistant turn never reaches the wire.
	assert.deepEqual(
		replay.map((message) => message.role),
		['user', 'user'],
	);
});

void test('keeps another model thinking out of the replay', async () => {
	const messages: Message[] = [
		{ role: 'user', content: 'hi', timestamp: 0 },
		assistant(
			[
				{
					type: 'thinking',
					thinking: 'their plan',
					signature: 'SIG',
				},
				{ type: 'text', text: 'answer' },
			],
			{
				provider: 'openai',
				api: 'openai-completions',
				model: 'gpt-x',
			},
		),
	];

	const replay = await replay_messages(messages);

	assert.deepEqual(replay[1], {
		role: 'assistant',
		content: [{ type: 'text', text: 'answer' }],
	});
});

void test('Opus 5.6 keeps signed thinking across direct Claude model switches', async () => {
	const thinking = {
		type: 'thinking',
		thinking: '',
		signature: 'SIG',
	} as const;

	const answer = { type: 'text', text: 'answer' } as const;

	const messages: Message[] = [
		{ role: 'user', content: 'hi', timestamp: 0 },
		assistant([thinking, answer], { model: 'claude-opus-5-5' }),
		{ role: 'user', content: 'next', timestamp: 1 },
		assistant([thinking, answer], {
			provider: 'openrouter',
			model: 'anthropic/claude-sonnet-5-6',
		}),
		{ role: 'user', content: 'continue', timestamp: 2 },
	];

	const { captured } = await run([message_start(), ...end_turn()], {
		model: opus_5_6(),
		context: { messages },
	});

	const replay = wire_list(captured[0].body.messages, 'messages');

	assert.deepEqual(replay[1].content, [thinking, answer]);
	assert.deepEqual(replay[3].content, [answer]);
});

void test('replaces images the model cannot read', async () => {
	const messages: Message[] = [
		{
			role: 'user',
			content: [{ type: 'text', text: 'look' }, image],
			timestamp: 0,
		},
	];

	const { captured } = await run([message_start(), ...end_turn()], {
		model: claude({ input: ['text'] }),
		context: { messages },
		simple: { cacheRetention: 'none' },
	});

	const body = captured[0]?.body;

	assert.deepEqual(wire_list(body?.messages, 'messages')[0], {
		role: 'user',
		content: [
			{ type: 'text', text: 'look' },
			{
				type: 'text',
				text: '(image omitted: model does not support images)',
			},
		],
	});
});

void test('fits the minimum thinking budget alongside the answer', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		model: claude({ maxTokens: 2048 }),
		simple: { reasoning: 'high' },
	});

	const body = captured[0]?.body;
	assert.equal(body?.max_tokens, 2048);
	assert.deepEqual(body?.thinking, {
		type: 'enabled',
		budget_tokens: 1024,
		display: 'summarized',
	});
});

void test('disables budgeted thinking when the minimum cannot fit', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		simple: { reasoning: 'high', maxTokens: 2047, temperature: 0.2 },
	});

	const { body, headers } = captured[0];
	assert.equal(body.max_tokens, 2047);
	assert.deepEqual(body.thinking, { type: 'disabled' });
	assert.equal(body.temperature, 0.2);
	assert.equal(headers.get('anthropic-beta'), null);
});

void test('thinking cannot push the reply past the remaining context', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		model: claude({ contextWindow: 12_289, maxTokens: 12_289 }),
		simple: { reasoning: 'high' },
	});

	const body = captured[0]?.body;
	assert.equal(body?.max_tokens, 8192);
	assert.deepEqual(body?.thinking, {
		type: 'enabled',
		budget_tokens: 8192 - 1024,
		display: 'summarized',
	});
});

void test('sends adaptive thinking as an effort level for Opus 5.6', async () => {
	const { reply, captured } = await run(
		[message_start(), ...end_turn()],
		{
			model: opus_5_6(),
			simple: { reasoning: 'xhigh', maxTokens: 1024 },
		},
	);

	const body = captured[0]?.body;
	assert.deepEqual(body?.thinking, {
		type: 'adaptive',
		display: 'summarized',
	});
	assert.equal(body?.model, 'claude-opus-5-6');
	assert.equal(captured[0].headers.get('anthropic-beta'), null);
	assert.deepEqual(body?.output_config, { effort: 'xhigh' });
	assert.equal(body?.max_tokens, 1024);
	assert.equal(reply.providerThinkingLevel, 'xhigh');
});

void test('disables thinking when no level is asked for and allows temperature', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		simple: { temperature: 0.2 },
	});

	const body = captured[0]?.body;
	assert.deepEqual(body?.thinking, { type: 'disabled' });
	assert.equal(body?.temperature, 0.2);
});

void test('leaves Opus 5.6 thinking at the provider default and omits temperature', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		model: opus_5_6(),
		simple: { temperature: 0.2 },
	});

	const { body, headers } = captured[0];

	assert.equal(body.thinking, undefined);
	assert.equal(body.output_config, undefined);
	assert.equal(body.temperature, undefined);
	assert.equal(headers.get('anthropic-beta'), null);
});

void test('sends tool choice, sampling, metadata and fallback models', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		context: {
			tools: [tool('lookup')],
			messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
		},
		model: claude({
			compat: {
				allowedFallbackModels: [
					{ provider: 'anthropic', model: 'claude-opus-5' },
				],
			},
		}),
		simple: {
			toolChoice: 'none',
			samplingParams: { top_p: 0.9, top_k: 5 },
			metadata: { user_id: 'user_a' },
		},
	});

	const body = captured[0]?.body;
	assert.deepEqual(body?.tool_choice, { type: 'none' });
	assert.equal(body?.top_p, 0.9);
	assert.equal(body?.top_k, 5);
	assert.deepEqual(body?.metadata, { user_id: 'user_a' });
	assert.deepEqual(body?.fallbacks, [{ model: 'claude-opus-5' }]);
});

void test('marks the cache with a one hour ttl for long retention only', async () => {
	const frames = [message_start(), ...end_turn()];

	const context: Context = {
		systemPrompt: 'Prompt',
		tools: [tool('lookup')],
		messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
	};

	const short = await run(frames, { context });

	const long = await run(frames, {
		context,
		simple: { cacheRetention: 'long' },
	});

	const none = await run(frames, {
		context,
		simple: { cacheRetention: 'none', sessionId: 'session_a' },
	});

	const ephemeral = { type: 'ephemeral' };

	const short_body = short.captured[0]?.body;

	assert.deepEqual(short_body?.system, [
		{ type: 'text', text: 'Prompt', cache_control: ephemeral },
	]);
	assert.deepEqual(
		wire_list(short_body?.tools, 'tools')[0]?.cache_control,
		ephemeral,
	);
	// A later conversation message, not only the assistant turn, carries the mark.
	assert.deepEqual(
		wire_list(short_body?.messages, 'messages').at(-1)?.content,
		[{ type: 'text', text: 'hi', cache_control: ephemeral }],
	);

	assert.deepEqual(long.captured[0]?.body.system, [
		{
			type: 'text',
			text: 'Prompt',
			cache_control: { type: 'ephemeral', ttl: '1h' },
		},
	]);
	assert.equal(
		JSON.stringify(none.captured[0]?.body).includes('cache_control'),
		false,
	);
});

void test('prices a reply a fallback model answered at its own rates', async () => {
	const { reply } = await run(
		[
			message_start(
				{ input_tokens: 10, output_tokens: 2 },
				{ model: 'claude-opus-5' },
			),
			block_start(0, { type: 'text', text: '' }),
			delta(0, { type: 'text_delta', text: 'ok' }),
			block_stop(0),
			...end_turn(),
		],
		{
			model: claude({
				compat: {
					allowedFallbackModels: [
						{
							provider: 'anthropic',
							model: 'claude-opus-5',
							cost: {
								input: 10,
								output: 50,
								cacheRead: 1,
								cacheWrite: 12.5,
							},
						},
					],
				},
			}),
		},
	);

	assert.equal(reply.responseModel, 'claude-opus-5');
	assert.equal(reply.usage.cost.total, (10 * 10 + 5 * 50) / 1e6);
});

// ---------------------------------------------------------------------------
// Auth and headers
// ---------------------------------------------------------------------------

void test('sends an API key as x-api-key and never as a bearer', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		simple: { reasoning: 'high' },
	});

	const headers = captured[0]?.headers;

	assert.equal(headers?.get('x-api-key'), 'test-key');
	assert.equal(headers?.get('authorization'), null);
	// Only the reasoning beta: no Claude Code or subscription betas.
	assert.deepEqual(headers?.get('anthropic-beta')?.split(','), [
		'interleaved-thinking-2025-05-14',
	]);
	assert.equal(captured[0]?.body.betas, undefined);
});

void test('sends a GitHub Copilot token as a bearer', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		model: claude({ provider: 'github-copilot' }),
		simple: { apiKey: 'copilot-token' },
	});

	const headers = captured[0]?.headers;

	assert.equal(headers?.get('authorization'), 'Bearer copilot-token');
	assert.equal(headers?.get('x-api-key'), null);
});

void test('moves betas a payload hook adds into the request header', async () => {
	const client = fake_client([message_start(), ...end_turn()]);

	await anthropic(
		claude(),
		{ messages: [{ role: 'user', content: 'hi', timestamp: 0 }] },
		{
			apiKey: 'test-key',
			maxRetries: 0,
			fetch: client.fetch_function,
			onPayload: (payload) => ({
				...payload,
				speed: 'fast',
				betas: ['fast-mode-2026-02-01'],
			}),
		},
		() => {},
	);

	assert.equal(client.requests[0]?.body.speed, 'fast');
	assert.equal(client.requests[0]?.body.betas, undefined);
	assert.deepEqual(
		client.requests[0]?.headers.get('anthropic-beta')?.split(','),
		['fast-mode-2026-02-01'],
	);
});

void test('stops streaming when the caller aborts', async () => {
	const controller = new AbortController();
	const events: AssistantMessageEvent[] = [];

	await assert.rejects(
		anthropic(
			claude(),
			{ messages: [{ role: 'user', content: 'hi', timestamp: 0 }] },
			{
				apiKey: 'test-key',
				maxRetries: 0,
				signal: controller.signal,
				fetch: fake_client([
					message_start(),
					block_start(0, { type: 'text', text: '' }),
					delta(0, { type: 'text_delta', text: 'slow' }),
					...end_turn(),
				]).fetch_function,
			},
			(event) => {
				events.push(event);

				if (event.type === 'text_delta') controller.abort();
			},
		),
		(error: Error) => error.name === 'AbortError',
	);

	assert.deepEqual(
		events.map((event) => event.type),
		['text_start', 'text_delta'],
	);
});

void test('accepts a credential the caller puts in a header', async () => {
	const { captured } = await run([message_start(), ...end_turn()], {
		simple: {
			apiKey: undefined,
			headers: { 'x-api-key': 'header-key' },
		},
	});

	assert.equal(captured[0]?.headers.get('x-api-key'), 'header-key');
});

void test('keeps the gateway authorization header the caller supplies', async () => {
	const model = claude({
		provider: 'openrouter',
		id: 'anthropic/claude-sonnet-5',
		baseUrl: 'https://openrouter.ai/api',
	});

	const { captured } = await run([message_start(), ...end_turn()], {
		model,
		simple: {
			apiKey: undefined,
			headers: { authorization: 'Bearer gateway-token' },
		},
	});

	const headers = captured[0]?.headers;

	assert.equal(headers?.get('authorization'), 'Bearer gateway-token');
	assert.equal(headers?.get('x-api-key'), null);
});

void test('reports a missing credential instead of sending an empty one', async () => {
	await assert.rejects(
		anthropic(
			claude(),
			{ messages: [] },
			{ maxRetries: 0 },
			() => {},
		),
		/No API key for provider: anthropic/,
	);
});

void test('sends the gateway session id only when caching is on', async () => {
	const model = claude({
		provider: 'openrouter',
		id: 'anthropic/claude-sonnet-5',
		baseUrl: 'https://openrouter.ai/api',
	});

	const frames = [message_start(), ...end_turn()];

	const cached = await run(frames, {
		model,
		simple: { sessionId: 'session_a' },
	});

	const uncached = await run(frames, {
		model,
		simple: { sessionId: 'session_a', cacheRetention: 'none' },
	});

	assert.equal(
		cached.captured[0]?.headers.get('x-session-id'),
		'session_a',
	);
	assert.equal(
		uncached.captured[0]?.headers.get('x-session-id'),
		null,
	);
});

void test('only marks strict tools the API can represent', async () => {
	const strict_tool: Tool = {
		...tool('lookup'),
		constrainedSampling: { type: 'json_schema', strict: 'prefer' },
	};

	const bounded_tool: Tool = {
		name: 'score',
		description: 'Score a city',
		parameters: {
			type: 'object',
			properties: { score: { type: 'number', minimum: 0 } },
			required: ['score'],
		},
		constrainedSampling: { type: 'json_schema', strict: 'prefer' },
	};

	const model = claude({
		compat: {
			supportsStrictTools: true,
			supportsEagerToolInputStreaming: false,
		},
	});

	const { captured } = await run([message_start(), ...end_turn()], {
		model,
		context: {
			tools: [strict_tool, bounded_tool],
			messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
		},
	});

	const tools = wire_list(captured[0]?.body.tools, 'tools');

	assert.equal(tools[0]?.strict, true);
	assert.equal(tools[0]?.eager_input_streaming, undefined);
	// `minimum` is rejected by Anthropic in strict mode: the tool is sent plain.
	assert.equal(tools[1]?.strict, undefined);

	const betas =
		captured[0]?.headers.get('anthropic-beta')?.split(',') ?? [];

	assert.ok(betas.includes('fine-grained-tool-streaming-2025-05-14'));
});

// ---------------------------------------------------------------------------
// Stops and errors
// ---------------------------------------------------------------------------

void test('maps each documented stop reason', async () => {
	const length = await run([
		message_start(),
		block_start(0, { type: 'text', text: '' }),
		delta(0, { type: 'text_delta', text: 'cut' }),
		block_stop(0),
		message_delta('max_tokens'),
		message_stop,
	]);

	assert.equal(length.reply.stopReason, 'length');

	await assert.rejects(
		run([
			message_start(),
			message_delta(
				'refusal',
				{ output_tokens: 2 },
				{
					stop_details: { explanation: 'I cannot help with that' },
				},
			),
			message_stop,
		]),
		/I cannot help with that/,
	);

	await assert.rejects(
		run([
			message_start(),
			message_delta('schema_enforcement_failed'),
			message_stop,
		]),
		/did not match the requested schema \(schema_enforcement_failed\)/,
	);

	await assert.rejects(
		run([
			message_start(),
			message_delta('brand_new_reason'),
			message_stop,
		]),
		/Unhandled Anthropic stop reason: brand_new_reason/,
	);
});

void test('rejects a stream that ends early or without a stop reason', async () => {
	await assert.rejects(
		run([
			message_start(),
			block_start(0, { type: 'text', text: '' }),
			delta(0, { type: 'text_delta', text: 'partial' }),
		]),
		/Anthropic stream ended before message_stop/,
	);

	await assert.rejects(
		run([message_start(), message_stop]),
		/Anthropic stream ended without a stop reason/,
	);
});

void test('reports an error frame and an error response', async () => {
	await assert.rejects(
		run([
			message_start(),
			frame('error', {
				type: 'error',
				error: { type: 'overloaded_error', message: 'Overloaded' },
			}),
		]),
		/Overloaded/,
	);

	const client = fake_client(
		() =>
			new Response(
				JSON.stringify({
					type: 'error',
					error: {
						type: 'invalid_request_error',
						message: 'bad request body',
					},
				}),
				{
					status: 400,
					headers: { 'content-type': 'application/json' },
				},
			),
	);

	await assert.rejects(
		anthropic(
			claude(),
			{ messages: [{ role: 'user', content: 'hi', timestamp: 0 }] },
			{
				apiKey: 'test-key',
				maxRetries: 0,
				fetch: client.fetch_function,
			},
			() => {},
		),
		/HTTP 400: bad request body/,
	);
});
