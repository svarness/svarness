/**
 * Behaviour tests for the OpenAI Responses adapter on its three routes.
 *
 * Every request goes to an injected `fetch` or to a loopback server this file
 * starts on 127.0.0.1: no provider endpoint, no key, no outbound socket. Each
 * test reads the request the adapter built as well as the reply it produced.
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import * as v from 'valibot';
import { adapter_runner } from './adapter-fixtures.ts';
import { responses } from './responses.ts';
import { make_stream } from './stream.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	JsonObject,
	Model,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
} from './types.ts';
import {
	wire_object,
	text_of as wire_text,
	type WireObject,
} from './wire-values.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const reasoning_model: Model = {
	id: 'gpt-5.2',
	name: 'GPT-5.2',
	api: 'openai-responses',
	provider: 'openai',
	baseUrl: 'https://api.openai.com/v1',
	input: ['text', 'image'],
	cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 1 },
	reasoning: true,
	thinkingLevelMap: {
		off: 'none',
		low: 'low',
		medium: 'medium',
		high: 'high',
	},
	compat: { supportsStrictMode: true },
	contextWindow: 400000,
	maxTokens: 128000,
};

const plain_model: Model = {
	...reasoning_model,
	id: 'gpt-4o',
	name: 'GPT-4o',
	reasoning: false,
	thinkingLevelMap: undefined,
};

const azure_model: Model = {
	...reasoning_model,
	id: 'gpt-5.2',
	api: 'azure-openai-responses',
	provider: 'azure',
	baseUrl: '',
};

const codex_model: Model = {
	...reasoning_model,
	id: 'gpt-5.6-luna',
	name: 'GPT-5.6 Luna',
	api: 'openai-codex-responses',
	provider: 'openai-codex',
	baseUrl: 'https://chatgpt.com/backend-api',
	compat: {},
};

/** A synthetic ChatGPT access token: header, claims and signature, unverified. */
function codex_token(account = 'acct_test'): string {
	const encode = (value: JsonObject) =>
		Buffer.from(JSON.stringify(value)).toString('base64url');

	return `${encode({ alg: 'RS256' })}.${encode({ 'https://api.openai.com/auth': { chatgpt_account_id: account } })}.signature`;
}

const lookup_tool: Tool = {
	name: 'lookup',
	description: 'Look up a city',
	parameters: {
		type: 'object',
		properties: { city: { type: 'string' } },
		required: ['city'],
		additionalProperties: false,
	},
	constrainedSampling: { type: 'json_schema', strict: 'prefer' },
};

// ---------------------------------------------------------------------------
// Stream fixtures
// ---------------------------------------------------------------------------

/** Responses events carry their type in the data; the `event:` line is optional. */
function typed(type: string, payload: JsonObject = {}): string {
	return `event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`;
}

const done_frame = 'data: [DONE]\n\n';

function added(index: number, item: JsonObject): string {
	return typed('response.output_item.added', {
		output_index: index,
		item,
	});
}

function item_done(index: number, item: JsonObject): string {
	return typed('response.output_item.done', {
		output_index: index,
		item,
	});
}

function completed(response: JsonObject): string {
	return typed('response.completed', { response });
}

const usage_frame = {
	input_tokens: 100,
	input_tokens_details: { cached_tokens: 20, cache_write_tokens: 10 },
	output_tokens: 10,
	output_tokens_details: { reasoning_tokens: 4 },
	total_tokens: 110,
};

const run = adapter_runner(responses, reasoning_model, 'sk-test');

function user(content: string): Context {
	return { messages: [{ role: 'user', content, timestamp: 0 }] };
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

function text_frame(chunks: string[]): string[] {
	const frames = [
		added(0, {
			type: 'message',
			id: 'msg_1',
			role: 'assistant',
			status: 'in_progress',
			content: [],
		}),
	];

	for (const chunk of chunks)
		frames.push(
			typed('response.output_text.delta', {
				output_index: 0,
				content_index: 0,
				delta: chunk,
			}),
		);
	frames.push(
		item_done(0, {
			type: 'message',
			id: 'msg_1',
			role: 'assistant',
			status: 'completed',
			content: [{ type: 'output_text', text: chunks.join('') }],
		}),
		completed({
			id: 'resp_1',
			status: 'completed',
			model: 'gpt-5.2',
			output: [],
			usage: usage_frame,
		}),
		done_frame,
	);

	return frames;
}

// ---------------------------------------------------------------------------
// Request conversion
// ---------------------------------------------------------------------------

void test('a conversation becomes input items and a developer instruction', async () => {
	const context: Context = {
		systemPrompt: 'Be terse.',
		messages: [
			{ role: 'user', content: 'look at this', timestamp: 0 },
			{
				role: 'user',
				content: [
					{ type: 'text', text: 'and this' },
					{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
				],
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']));
	const body = requests[0]!.body;

	assert.equal(body.model, 'gpt-5.2');
	assert.equal(body.stream, true);
	assert.equal(body.store, false);
	assert.deepEqual(body.input, [
		{ role: 'developer', content: 'Be terse.' },
		{
			role: 'user',
			content: [{ type: 'input_text', text: 'look at this' }],
		},
		{
			role: 'user',
			content: [
				{ type: 'input_text', text: 'and this' },
				{
					type: 'input_image',
					detail: 'auto',
					image_url: 'data:image/png;base64,AAAA',
				},
			],
		},
	]);
});

void test('a model without reasoning takes a system instruction and no reasoning field', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		model: plain_model,
		reasoning: 'high',
	});

	const body = requests[0]!.body;

	assert.deepEqual(body.input, [
		{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] },
	]);
	assert.equal('reasoning' in body, false);
	assert.equal('include' in body, false);
});

void test('an image on a text-only model becomes a placeholder', async () => {
	const model: Model = { ...reasoning_model, input: ['text'] };

	const context: Context = {
		messages: [
			{
				role: 'user',
				content: [
					{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
				],
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']), {
		model,
	});

	assert.deepEqual(requests[0]!.body.input, [
		{
			role: 'user',
			content: [
				{
					type: 'input_text',
					text: '(image omitted: model does not support images)',
				},
			],
		},
	]);
});

void test('a session id becomes the prompt cache key, with retention for the long tier', async () => {
	const short = await run(user('hi'), text_frame(['ok']), {
		sessionId: 'session-1',
	});

	assert.equal(short.requests[0]!.body.prompt_cache_key, 'session-1');
	assert.equal(
		'prompt_cache_retention' in short.requests[0]!.body,
		false,
	);
	assert.equal(
		short.requests[0]!.headers.get('session-id'),
		'session-1',
	);
	assert.equal(
		short.requests[0]!.headers.get('x-client-request-id'),
		'session-1',
	);

	const long = await run(user('hi'), text_frame(['ok']), {
		sessionId: 'session-1',
		cacheRetention: 'long',
	});

	assert.equal(long.requests[0]!.body.prompt_cache_retention, '24h');

	const none = await run(user('hi'), text_frame(['ok']), {
		sessionId: 'session-1',
		cacheRetention: 'none',
	});

	assert.equal('prompt_cache_key' in none.requests[0]!.body, false);
	assert.equal(none.requests[0]!.headers.get('session-id'), null);
});

void test('the environment can ask for the long cache tier', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		sessionId: 's',
		env: { PI_CACHE_RETENTION: 'long' },
	});

	assert.equal(requests[0]!.body.prompt_cache_retention, '24h');
});

void test('an explicit-cache host gets cache options instead of a retention field', async () => {
	const model: Model = {
		...reasoning_model,
		compat: {
			supportsStrictMode: true,
			supportsExplicitPromptCacheMode: true,
		},
	};

	const long = await run(user('hi'), text_frame(['ok']), {
		model,
		sessionId: 's',
		cacheRetention: 'long',
	});

	assert.deepEqual(long.requests[0]!.body.prompt_cache_options, {
		ttl: '30m',
	});
	assert.equal(
		'prompt_cache_retention' in long.requests[0]!.body,
		false,
	);

	const explicit = await run(user('hi'), text_frame(['ok']), {
		model,
		cacheRetention: 'none',
	});

	assert.deepEqual(explicit.requests[0]!.body.prompt_cache_options, {
		mode: 'explicit',
	});
});

void test('a long session id is cut to 64 characters', async () => {
	const session = 'x'.repeat(100);

	const { requests } = await run(user('hi'), text_frame(['ok']), {
		sessionId: session,
	});

	assert.equal(
		wire_text(requests[0]!.body.prompt_cache_key)?.length,
		64,
	);
	assert.equal(
		requests[0]!.headers.get('session-id'),
		'x'.repeat(64),
	);
});

void test('tools are function items and carry strict only where the route takes it', async () => {
	const context: Context = {
		systemPrompt: 'p',
		tools: [lookup_tool],
		messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
	};

	const strict = await run(context, text_frame(['ok']));
	assert.deepEqual(strict.requests[0]!.body.tools, [
		{
			type: 'function',
			name: 'lookup',
			description: 'Look up a city',
			parameters: lookup_tool.parameters,
			strict: true,
		},
	]);

	const lenient = await run(context, text_frame(['ok']), {
		model: { ...reasoning_model, compat: {} },
	});

	assert.equal(
		'strict' in
			wire_list(lenient.requests[0]!.body.tools, 'tools')[0]!,
		false,
	);
});

void test('preserves dictionary keys for preferred and required strict tools', async () => {
	const parameters = {
		type: 'object',
		properties: {
			source: { type: 'string' },
			args: {
				type: 'object',
				additionalProperties: { type: 'string' },
			},
		},
		required: ['source', 'args'],
		additionalProperties: false,
	};

	const watch = { ...lookup_tool, name: 'watch', parameters };

	const required: Tool = {
		...watch,
		name: 'required',
		constrainedSampling: { type: 'json_schema', strict: 'require' },
	};

	const { requests } = await run(
		{ ...user('watch'), tools: [watch, required, lookup_tool] },
		text_frame(['ok']),
	);

	const tools = wire_list(requests[0]!.body.tools, 'tools');
	assert.deepEqual(
		tools.map((tool) => tool.strict),
		[false, true, true],
	);
	assert.deepEqual(tools[0]!.parameters, parameters);
	assert.deepEqual(tools[1]!.parameters, parameters);
});

void test('tool choice is sent only when asked for', async () => {
	const implicit = await run(user('hi'), text_frame(['ok']));
	assert.equal('tool_choice' in implicit.requests[0]!.body, false);

	const explicit = await run(user('hi'), text_frame(['ok']), {
		toolChoice: 'none',
	});

	assert.equal(explicit.requests[0]!.body.tool_choice, 'none');
});

void test('a thinking level maps to reasoning effort with the summary and encrypted reasoning', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		reasoning: 'high',
	});

	const body = requests[0]!.body;

	assert.deepEqual(body.reasoning, {
		effort: 'high',
		summary: 'auto',
	});
	assert.deepEqual(body.include, ['reasoning.encrypted_content']);
});

void test('a level the model does not offer is clamped before mapping', async () => {
	const model: Model = {
		...reasoning_model,
		thinkingLevelMap: {
			off: 'none',
			low: 'low',
			medium: null,
			high: null,
			xhigh: null,
		},
	};

	const { requests } = await run(user('hi'), text_frame(['ok']), {
		model,
		reasoning: 'xhigh',
	});

	assert.deepEqual(requests[0]!.body.reasoning, {
		effort: 'low',
		summary: 'auto',
	});

	const mapped = await run(user('hi'), text_frame(['ok']), {
		model,
		reasoning: 'low',
	});

	assert.deepEqual(mapped.requests[0]!.body.reasoning, {
		effort: 'low',
		summary: 'auto',
	});
});

void test('no requested level sends the off mapping, and a null off mapping sends nothing', async () => {
	const off = await run(user('hi'), text_frame(['ok']));
	assert.deepEqual(off.requests[0]!.body.reasoning, {
		effort: 'none',
	});

	const always: Model = {
		...reasoning_model,
		thinkingLevelMap: { off: null, high: 'high' },
	};

	const nothing = await run(user('hi'), text_frame(['ok']), {
		model: always,
	});

	assert.equal('reasoning' in nothing.requests[0]!.body, false);
});

void test('an output limit is raised to the API minimum and sampling parameters land last', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		maxTokens: 5,
		temperature: 0.2,
		samplingParams: { top_p: 0.9, store: true },
	});

	const body = requests[0]!.body;

	assert.equal(body.max_output_tokens, 16);
	assert.equal(body.temperature, 0.2);
	assert.equal(body.top_p, 0.9);
	assert.equal(body.store, true);
});

void test('a Sign in with ChatGPT request carries no output limit', async () => {
	// An OpenAI credential that is not an API key is a subscription token, and
	// that endpoint rejects max_output_tokens.
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		maxTokens: 4096,
		apiKey: 'chatgpt-access-token',
	});

	assert.equal(requests[0]!.body.max_output_tokens, undefined);
});

void test('an API key request carries the output limit it is given', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		maxTokens: 4096,
		apiKey: 'sk-test',
	});

	assert.equal(requests[0]!.body.max_output_tokens, 4096);
});

void test('assistant history replays reasoning, message ids and tool calls', async () => {
	const assistant: AssistantMessage = {
		role: 'assistant',
		api: 'openai-responses',
		provider: 'openai',
		model: 'gpt-5.2',
		content: [
			{
				type: 'thinking',
				thinking: 'thought',
				replay: {
					kind: 'response',
					item: { type: 'reasoning', id: 'rs_1' },
					encrypted: 'cipher',
				},
			},
			{
				type: 'text',
				text: 'calling',
				replay: { id: 'msg_abc', phase: 'commentary' },
			},
			{
				type: 'toolCall',
				id: 'call_a|fc_item_a',
				name: 'lookup',
				arguments: { city: 'Oslo' },
			},
		],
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
	};

	const context: Context = {
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			assistant,
			{
				role: 'toolResult',
				toolCallId: 'call_a|fc_item_a',
				toolName: 'lookup',
				content: [{ type: 'text', text: '{"temp":4}' }],
				isError: false,
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']));
	const input = wire_list(requests[0]!.body.input, 'input');

	assert.deepEqual(input[1], {
		type: 'reasoning',
		id: 'rs_1',
		encrypted_content: 'cipher',
	});
	assert.deepEqual(input[2], {
		type: 'message',
		role: 'assistant',
		status: 'completed',
		id: 'msg_abc',
		content: [
			{ type: 'output_text', text: 'calling', annotations: [] },
		],
		phase: 'commentary',
	});
	assert.deepEqual(input[3], {
		type: 'function_call',
		call_id: 'call_a',
		name: 'lookup',
		arguments: '{"city":"Oslo"}',
		status: 'completed',
		id: 'fc_item_a',
	});
	assert.deepEqual(input[4], {
		type: 'function_call_output',
		call_id: 'call_a',
		output: '{"temp":4}',
	});
});

void test('history from another model drops the item id and encrypted reasoning', async () => {
	const assistant: AssistantMessage = {
		role: 'assistant',
		api: 'openai-completions',
		provider: 'openai',
		model: 'gpt-4o',
		content: [
			{
				type: 'thinking',
				thinking: 'thought',
				replay: {
					kind: 'response',
					item: { type: 'reasoning', id: 'rs_1' },
				},
			},
			{
				type: 'toolCall',
				id: 'call_b|fc_item_b',
				name: 'lookup',
				arguments: {},
			},
		],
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
	};

	const context: Context = {
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			assistant,
			{
				role: 'toolResult',
				toolCallId: 'call_b|fc_item_b',
				toolName: 'lookup',
				content: [{ type: 'text', text: 'ok' }],
				isError: false,
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']));
	const input = wire_list(requests[0]!.body.input, 'input');

	assert.equal(input.length, 3);
	assert.equal(input[1]!.type, 'function_call');
	assert.equal('id' in input[1]!, false);
	assert.equal(input[2]!.call_id, 'call_b');
});

void test('tool output keeps images only for a model that reads them', async () => {
	const content: Context['messages'] = [
		{
			role: 'toolResult',
			toolCallId: 'call_a|x',
			toolName: 'shot',
			content: [
				{ type: 'text', text: 'screenshot' },
				{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
			],
			isError: false,
			timestamp: 0,
		},
	];

	const context: Context = {
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			...content,
		],
	};

	const with_images = await run(context, text_frame(['ok']));

	const with_images_input = wire_list(
		with_images.requests[0]!.body.input,
		'input',
	);

	assert.deepEqual(with_images_input[1]?.output, [
		{ type: 'input_text', text: 'screenshot' },
		{
			type: 'input_image',
			detail: 'auto',
			image_url: 'data:image/png;base64,AAAA',
		},
	]);

	const text_only = await run(context, text_frame(['ok']), {
		model: { ...reasoning_model, input: ['text'] },
	});

	const text_only_input = wire_list(
		text_only.requests[0]!.body.input,
		'input',
	);

	assert.equal(text_only_input[1]?.output, 'screenshot');
});

// ---------------------------------------------------------------------------
// Stream
// ---------------------------------------------------------------------------

void test('a text stream reports deltas and finishes with usage', async () => {
	const { reply, events } = await run(
		user('hi'),
		text_frame(['Hel', 'lo', '!']),
	);

	assert.equal(text_of(reply), 'Hello!');
	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.responseId, 'resp_1');
	assert.equal(reply.rawStopReason, 'completed');
	assert.deepEqual(
		events.map((event) => event.type),
		[
			'text_start',
			'text_delta',
			'text_delta',
			'text_delta',
			'text_end',
		],
	);
	assert.deepEqual(
		events
			.filter((event) => event.type === 'text_delta')
			.map((event) =>
				event.type === 'text_delta' ? event.delta : '',
			),
		['Hel', 'lo', '!'],
	);

	assert.equal(reply.usage.input, 70);
	assert.equal(reply.usage.cacheRead, 20);
	assert.equal(reply.usage.cacheWrite, 10);
	assert.equal(reply.usage.output, 10);
	assert.equal(reply.usage.reasoning, 4);
	assert.equal(reply.usage.totalTokens, 110);
	assert.ok(
		Math.abs(
			reply.usage.cost.total -
				(70 * 1 + 10 * 2 + 20 * 0.5 + 10 * 1) / 1e6,
		) < 1e-12,
	);
});

void test('reasoning summary deltas become a thinking block with the replay signature', async () => {
	const item = {
		type: 'reasoning',
		id: 'rs_1',
		summary: [{ type: 'summary_text', text: 'weighed it' }],
		encrypted_content: 'cipher',
	};

	const frames = [
		added(0, { type: 'reasoning', id: 'rs_1', summary: [] }),
		typed('response.reasoning_summary_text.delta', {
			output_index: 0,
			summary_index: 0,
			delta: 'weighed',
		}),
		typed('response.reasoning_summary_text.delta', {
			output_index: 0,
			summary_index: 0,
			delta: ' it',
		}),
		typed('response.reasoning_summary_part.done', {
			output_index: 0,
			summary_index: 0,
		}),
		item_done(0, item),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [item],
			usage: usage_frame,
		}),
		done_frame,
	];

	const { reply, events } = await run(user('hi'), frames);

	const thinking = reply.content.find(
		(block): block is ThinkingContent => block.type === 'thinking',
	);

	assert.ok(thinking, 'the reply should carry one thinking block');
	assert.equal(thinking.thinking, 'weighed it');
	const { encrypted_content, ...fields } = item;
	assert.deepEqual(thinking.replay, {
		kind: 'response',
		item: fields,
		encrypted: encrypted_content,
	});
	assert.ok(events.some((event) => event.type === 'thinking_delta'));
	assert.equal(
		events.filter((event) => event.type === 'thinking_end').length,
		1,
	);
});

void test('tool call arguments stream and are parsed when the item completes', async () => {
	const frames = [
		added(0, {
			type: 'function_call',
			id: 'fc_item_a',
			call_id: 'call_a',
			name: 'lookup',
			arguments: '',
			status: 'in_progress',
		}),
		typed('response.function_call_arguments.delta', {
			output_index: 0,
			delta: '{"city":',
		}),
		typed('response.function_call_arguments.delta', {
			output_index: 0,
			delta: '"Oslo"}',
		}),
		item_done(0, {
			type: 'function_call',
			id: 'fc_item_a',
			call_id: 'call_a',
			name: 'lookup',
			arguments: '{"city":"Oslo"}',
			status: 'completed',
		}),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [],
			usage: usage_frame,
		}),
		done_frame,
	];

	const { reply, events } = await run(
		{
			systemPrompt: 'p',
			tools: [lookup_tool],
			messages: [{ role: 'user', content: 'hi', timestamp: 0 }],
		},
		frames,
	);

	const call = reply.content.find(
		(block): block is ToolCall => block.type === 'toolCall',
	);

	assert.ok(call, 'the reply should carry one tool call');
	assert.equal(call.id, 'call_a|fc_item_a');
	assert.equal(call.name, 'lookup');
	assert.deepEqual(call.arguments, { city: 'Oslo' });
	assert.equal(call.argumentsError, undefined);
	assert.equal(reply.stopReason, 'toolUse');
	assert.deepEqual(
		events
			.filter((event) => event.type === 'toolcall_delta')
			.map((event) =>
				event.type === 'toolcall_delta' ? event.delta : '',
			),
		['{"city":', '"Oslo"}'],
	);
	assert.equal(
		events.filter((event) => event.type === 'toolcall_end').length,
		1,
	);
});

void test('arguments that are not a JSON object are reported on the call', async () => {
	const frames = [
		added(0, {
			type: 'function_call',
			id: 'fc_item_a',
			call_id: 'call_a',
			name: 'lookup',
			arguments: '',
		}),
		item_done(0, {
			type: 'function_call',
			id: 'fc_item_a',
			call_id: 'call_a',
			name: 'lookup',
			arguments: '{"city":',
		}),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [],
			usage: usage_frame,
		}),
		done_frame,
	];

	const { reply } = await run(user('hi'), frames);

	const call = reply.content.find(
		(block): block is ToolCall => block.type === 'toolCall',
	);

	assert.ok(call, 'the reply should carry one tool call');
	assert.deepEqual(call.arguments, {});
	assert.match(
		call.argumentsError ?? '',
		/Received arguments:\n\{"city":/,
	);
});

void test('a truncated answer is a length stop and a filtered one is an error', async () => {
	const truncated = await run(user('hi'), [
		...text_frame(['partial']).slice(0, -3),
		typed('response.incomplete', {
			response: {
				id: 'resp_1',
				status: 'incomplete',
				incomplete_details: { reason: 'max_output_tokens' },
				output: [],
				usage: usage_frame,
			},
		}),
		done_frame,
	]);

	assert.equal(truncated.reply.stopReason, 'length');
	assert.equal(
		truncated.reply.rawStopReason,
		'incomplete.max_output_tokens',
	);
	assert.equal(text_of(truncated.reply), 'partial');

	const filtered = await run(user('hi'), [
		typed('response.incomplete', {
			response: {
				id: 'resp_1',
				status: 'incomplete',
				incomplete_details: { reason: 'content_filter' },
				output: [],
			},
		}),
		done_frame,
	]);

	assert.equal(filtered.reply.stopReason, 'error');
	assert.match(filtered.reply.errorMessage ?? '', /content_filter/);
});

void test('a failed response keeps what arrived and reports the provider error', async () => {
	const { reply } = await run(user('hi'), [
		...text_frame(['half']).slice(0, -3),
		typed('response.failed', {
			response: {
				id: 'resp_1',
				status: 'failed',
				error: { code: 'server_error', message: 'boom' },
			},
		}),
		done_frame,
	]);

	assert.equal(reply.stopReason, 'error');
	assert.equal(reply.errorMessage, 'boom');
	assert.equal(reply.error_kind, 'service_unavailable');
	assert.equal(text_of(reply), 'half');
});

void test('an error event fails the request', async () => {
	await assert.rejects(
		run(user('hi'), [
			typed('error', { code: 'rate_limit', message: 'slow down' }),
		]),
		/Error Code rate_limit: slow down/,
	);
});

void test('a stream without a terminal event fails instead of looking complete', async () => {
	await assert.rejects(
		run(user('hi'), text_frame(['hi']).slice(0, 2)),
		/before a terminal response event/,
	);
});

void test('a completed stream with an unfinished tool call fails', async () => {
	const frames = [
		added(0, {
			type: 'function_call',
			id: 'fc_item_a',
			call_id: 'call_a',
			name: 'lookup',
			arguments: '',
		}),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [],
			usage: usage_frame,
		}),
		done_frame,
	];

	await assert.rejects(
		run(user('hi'), frames),
		/unfinished tool call: lookup \(call_a\|fc_item_a\)/,
	);
});

void test('an item delivered only in output_item.done is still read', async () => {
	const { reply } = await run(user('hi'), [
		item_done(0, {
			type: 'message',
			id: 'msg_1',
			role: 'assistant',
			status: 'completed',
			content: [{ type: 'output_text', text: 'whole item' }],
		}),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [],
			usage: usage_frame,
		}),
		done_frame,
	]);

	assert.equal(text_of(reply), 'whole item');
	assert.equal(reply.stopReason, 'stop');
});

void test('a failed response still reports the usage it received', async () => {
	const { reply } = await run(user('hi'), [
		typed('response.failed', {
			response: {
				id: 'resp_1',
				status: 'failed',
				error: { message: 'boom' },
				usage: usage_frame,
			},
		}),
		done_frame,
	]);

	assert.equal(reply.stopReason, 'error');
	assert.equal(reply.usage.output, 10);
});

void test('a malformed event fails the request', async () => {
	await assert.rejects(
		run(user('hi'), ['data: {not json}\n\n']),
		/Malformed OpenAI Responses stream event/,
	);
});

void test('a transient status is retried before the stream is read', async () => {
	let calls = 0;
	const statuses: number[] = [];

	const { reply } = await run(
		user('hi'),
		() => {
			calls++;

			if (calls === 1)
				return new Response('{"error":{"message":"busy"}}', {
					status: 429,
					headers: { 'retry-after-ms': '0' },
				});

			return new Response(text_frame(['ok']).join(''), {
				status: 200,
			});
		},
		{
			onResponse: (response) => {
				statuses.push(response.status);
			},
		},
	);

	assert.equal(reply.stopReason, 'stop');
	assert.equal(text_of(reply), 'ok');
	assert.deepEqual(statuses, [429, 200]);
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

void test('the OpenAI route sends a bearer token and appends the endpoint path', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']));

	assert.equal(
		requests[0]!.url,
		'https://api.openai.com/v1/responses',
	);
	assert.equal(
		requests[0]!.headers.get('authorization'),
		'Bearer sk-test',
	);
	assert.equal(
		requests[0]!.headers.get('content-type'),
		'application/json',
	);
});

void test('a supplied authorization header stands in for the API key', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		apiKey: undefined,
		headers: { authorization: 'Bearer from-host' },
	});

	assert.equal(
		requests[0]!.headers.get('authorization'),
		'Bearer from-host',
	);
});

void test('a missing credential fails before any request', async () => {
	await assert.rejects(
		run(user('hi'), text_frame(['ok']), { apiKey: undefined }),
		/No API key for provider: openai/,
	);
});

void test('the Azure route sends api-key, the v1 path and the deployment name', async () => {
	const env = {
		AZURE_OPENAI_BASE_URL: 'https://example.openai.azure.com',
		AZURE_OPENAI_DEPLOYMENT_NAME_MAP: 'gpt-5.2=prod-gpt5',
	};

	const { requests } = await run(user('hi'), text_frame(['ok']), {
		model: azure_model,
		apiKey: 'azure-key',
		env,
	});

	const request = requests[0]!;

	assert.equal(
		request.url,
		'https://example.openai.azure.com/openai/v1/responses?api-version=v1',
	);
	assert.equal(request.headers.get('api-key'), 'azure-key');
	assert.equal(request.headers.get('authorization'), null);
	assert.equal(request.body.model, 'prod-gpt5');
});

void test('the Azure route names a resource and honours an api version', async () => {
	const env = {
		AZURE_OPENAI_RESOURCE_NAME: 'contoso',
		AZURE_OPENAI_API_VERSION: '2025-04-01-preview',
	};

	const { requests } = await run(user('hi'), text_frame(['ok']), {
		model: azure_model,
		apiKey: 'azure-key',
		env,
	});

	assert.equal(
		requests[0]!.url,
		'https://contoso.openai.azure.com/openai/v1/responses?api-version=2025-04-01-preview',
	);
	assert.equal(requests[0]!.body.model, 'gpt-5.2');
});

void test('Azure reasoning withheld until the terminal response is backfilled', async () => {
	const item = {
		type: 'reasoning',
		id: 'rs_1',
		summary: [{ type: 'summary_text', text: 'thought' }],
	};

	const frames = [
		added(0, item),
		item_done(0, item),
		completed({
			id: 'resp_1',
			status: 'completed',
			output: [{ ...item, encrypted_content: 'late-cipher' }],
			usage: usage_frame,
		}),
		done_frame,
	];

	const { reply } = await run(user('hi'), frames, {
		model: azure_model,
		apiKey: 'azure-key',
		env: {
			AZURE_OPENAI_BASE_URL: 'https://example.openai.azure.com',
		},
	});

	const thinking = reply.content.find(
		(block): block is ThinkingContent => block.type === 'thinking',
	);

	assert.ok(thinking, 'the reply should carry one thinking block');
	assert.equal(
		thinking.replay?.kind === 'response' && thinking.replay.encrypted,
		'late-cipher',
	);
});

void test('the Codex route sends its own endpoint, token, account and stream flags', async () => {
	const { requests } = await run(user('hi'), text_frame(['ok']), {
		model: codex_model,
		apiKey: codex_token('acct_42'),
		sessionId: 'session-9',
	});

	const request = requests[0]!;

	assert.equal(
		request.url,
		'https://chatgpt.com/backend-api/codex/responses',
	);
	assert.equal(
		request.headers.get('authorization'),
		`Bearer ${codex_token('acct_42')}`,
	);
	assert.equal(request.headers.get('chatgpt-account-id'), 'acct_42');
	assert.equal(
		request.headers.get('openai-beta'),
		'responses=experimental',
	);
	assert.equal(request.headers.get('originator'), 'svarness');
	assert.equal(request.headers.get('session-id'), 'session-9');
	assert.equal(request.body.store, false);
	assert.deepEqual(request.body.text, { verbosity: 'low' });
	assert.equal(request.body.tool_choice, 'auto');
	assert.equal(request.body.parallel_tool_calls, true);
	assert.equal(request.body.prompt_cache_key, 'session-9');
	assert.equal('prompt_cache_retention' in request.body, false);
	assert.deepEqual(request.body.include, [
		'reasoning.encrypted_content',
	]);
});

void test('Codex declares strict tools once, with nullable placeholders for optional arguments', async () => {
	const optional = { type: 'integer', minimum: 1 };

	const parameters = {
		type: 'object',
		properties: {
			path: { type: 'string' },
			offset: optional,
			edits: {
				type: 'array',
				items: { type: 'object', properties: { line: optional } },
			},
		},
		required: ['path'],
		additionalProperties: false,
	};

	const tool = { ...lookup_tool, name: 'read', parameters };

	const item = {
		type: 'function_call',
		name: 'read',
		call_id: 'call_a',
	};

	const { requests, reply } = await run(
		{ ...user('hi'), systemPrompt: 'test', tools: [tool] },
		[
			added(0, { ...item, arguments: '' }),
			item_done(0, {
				...item,
				arguments:
					'{"path":"a.ts","offset":null,"edits":[{"line":null}]}',
			}),
			completed({ id: 'resp_1', status: 'completed', output: [] }),
			done_frame,
		],
		{
			model: {
				...codex_model,
				compat: {
					supportsAdditionalTools: true,
					supportsMidConvoSystemMessages: true,
				},
			},
			apiKey: codex_token(),
		},
	);

	const body = requests[0]!.body;
	assert.equal(body.tools, undefined);
	assert.ok(Array.isArray(body.input));

	const declarations = body.input.filter(
		(item) => item.type === 'additional_tools',
	);

	assert.equal(declarations.length, 1);
	const [sent] = declarations[0].tools;
	assert.equal(sent.strict, true);
	assert.deepEqual(sent.parameters.required, [
		'path',
		'offset',
		'edits',
	]);
	assert.deepEqual(sent.parameters.properties.offset, {
		anyOf: [optional, { type: 'null' }],
	});
	const nested = sent.parameters.properties.edits.anyOf[0].items;
	assert.equal(nested.additionalProperties, false);
	assert.deepEqual(nested.required, ['line']);
	assert.deepEqual(parameters.required, ['path']);
	assert.equal(parameters.properties.offset, optional);

	const call = reply.content.find(
		(block) => block.type === 'toolCall',
	);

	assert.deepEqual(call?.arguments, { path: 'a.ts', edits: [{}] });
});

void test('a Codex token without an account claim fails before any request', async () => {
	await assert.rejects(
		run(user('hi'), text_frame(['ok']), {
			model: codex_model,
			apiKey: 'not-a-token',
		}),
		/account id/,
	);
});

void test('the Codex route reads response.done and keeps end_turn', async () => {
	const { reply } = await run(
		user('hi'),
		[
			...text_frame(['ok']).slice(0, -3),
			typed('response.done', {
				response: {
					id: 'resp_2',
					status: 'completed',
					end_turn: true,
					output: [],
					usage: usage_frame,
				},
			}),
			done_frame,
		],
		{ model: codex_model, apiKey: codex_token() },
	);

	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.endTurn, true);
	assert.equal(reply.usage.output, 10);
});

void test('an unknown response status is an error, not a finished answer', async () => {
	const { reply } = await run(user('hi'), [
		typed('response.completed', {
			response: { id: 'resp_1', status: 'in_progress', output: [] },
		}),
		done_frame,
	]);

	assert.equal(reply.stopReason, 'error');
	assert.match(reply.errorMessage ?? '', /ended while in_progress/);
});

// ---------------------------------------------------------------------------
// Loopback socket: native SSE over HTTP
// ---------------------------------------------------------------------------

function loopback(
	handler: (reply: import('node:http').ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
	return new Promise((resolve) => {
		const server = createServer((_request, response) => {
			response.writeHead(200, {
				'content-type': 'text/event-stream',
			});
			handler(response);
		});

		server.listen(0, '127.0.0.1', () => {
			// SAFETY: the listener is bound to an IPv4 port, so `address()`
			// returns a socket address rather than a pipe path.
			const address = server.address() as AddressInfo;
			resolve({
				url: `http://127.0.0.1:${address.port}`,
				close: () =>
					new Promise((done) => {
						server.closeAllConnections();
						server.close(() => done());
					}),
			});
		});
	});
}

void test('a loopback server streams SSE split across chunk boundaries', async () => {
	const body = text_frame(['Hello', ' world']).join('');

	const server = await loopback((response) => {
		// One byte per write, so every event is split mid-line and mid-key.
		let offset = 0;

		const timer = setInterval(() => {
			if (offset >= body.length) {
				clearInterval(timer);
				response.end();

				return;
			}

			response.write(body.slice(offset, offset + 3));
			offset += 3;
		}, 0);
	});

	try {
		const model: Model = { ...plain_model, baseUrl: server.url };

		const reply = await responses(
			model,
			user('hi'),
			{ apiKey: 'sk-test' },
			() => {},
		);

		assert.equal(text_of(reply), 'Hello world');
		assert.equal(reply.stopReason, 'stop');
	} finally {
		await server.close();
	}
});

void test('aborting mid-stream ends the stream as aborted', async () => {
	const server = await loopback((response) => {
		response.write(
			added(0, {
				type: 'message',
				id: 'msg_1',
				role: 'assistant',
				content: [],
			}),
		);
		response.write(
			typed('response.output_text.delta', {
				output_index: 0,
				delta: 'partial answer',
			}),
		);
	});

	const controller = new AbortController();

	try {
		const model: Model = { ...plain_model, baseUrl: server.url };

		const stream = make_stream(
			model,
			(emit) =>
				responses(
					model,
					user('hi'),
					{ apiKey: 'sk-test', signal: controller.signal },
					emit,
				),
			{ signal: controller.signal },
		);

		const events: AssistantMessageEvent[] = [];

		for await (const event of stream) {
			events.push(event);

			if (event.type === 'text_delta') controller.abort();
		}

		const reply = await stream.result();

		assert.equal(reply.stopReason, 'aborted');
		assert.equal(text_of(reply), 'partial answer');
		assert.equal(events.at(-1)?.type, 'error');
	} finally {
		await server.close();
	}
});

void test('tools declared mid-conversation become additional_tools items where the host takes them', async () => {
	const extra: Tool = {
		name: 'forecast',
		description: 'Weather',
		parameters: { type: 'object', properties: {} },
	};

	const context: Context = {
		systemPrompt: 'p',
		tools: [lookup_tool],
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			{
				role: 'system',
				content: 'More tools are ready.',
				toolsAdded: [extra],
				timestamp: 0,
			},
		],
	};

	const model: Model = {
		...reasoning_model,
		compat: {
			supportsStrictMode: true,
			supportsAdditionalTools: true,
		},
	};

	const { requests } = await run(context, text_frame(['ok']), {
		model,
	});

	const input = wire_list(requests[0]!.body.input, 'input');

	assert.equal(input[2]!.role, 'developer');
	assert.equal(input[3]?.type, 'additional_tools');
	assert.deepEqual(
		wire_list(input[3]?.tools, 'additional tools').map(
			(tool) => tool.name,
		),
		['forecast'],
	);
});

void test('a host without additional_tools keeps the top-level tool list only', async () => {
	const extra: Tool = {
		name: 'forecast',
		description: 'Weather',
		parameters: { type: 'object', properties: {} },
	};

	const context: Context = {
		systemPrompt: 'p',
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			{
				role: 'system',
				content: 'More tools are ready.',
				toolsAdded: [extra],
				toolsRemoved: [{ name: 'lookup' }],
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']));
	const input = wire_list(requests[0]!.body.input, 'input');

	assert.equal(
		input.some((item) => item.type === 'additional_tools'),
		false,
	);
	assert.equal(
		input.some((item) =>
			(wire_text(item.content) ?? '').includes('no longer available'),
		),
		false,
	);
});

void test('a removed tool is announced where the host takes additional_tools', async () => {
	const model: Model = {
		...reasoning_model,
		compat: {
			supportsStrictMode: true,
			supportsAdditionalTools: true,
		},
	};

	const context: Context = {
		systemPrompt: 'p',
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			{
				role: 'system',
				content: '',
				toolsRemoved: [{ name: 'lookup' }],
				timestamp: 0,
			},
		],
	};

	const { requests } = await run(context, text_frame(['ok']), {
		model,
	});

	const input = wire_list(requests[0]!.body.input, 'input');

	assert.equal(input.length, 3);
	assert.match(
		wire_text(input[2]?.content) ?? '',
		/no longer available\. Do not call them:\n- lookup/,
	);
});

void test('a text block replays with the same message id', async () => {
	const first = await run(user('hi'), text_frame(['answer']));

	const text = first.reply.content.find(
		(block): block is TextContent => block.type === 'text',
	);

	assert.equal(text?.replay?.id, 'msg_1');

	const context: Context = {
		messages: [
			{ role: 'user', content: 'hi', timestamp: 0 },
			first.reply,
		],
	};

	const second = await run(context, text_frame(['again']));

	const replayed = wire_list(
		second.requests[0]!.body.input,
		'input',
	)[1]!;

	assert.equal(replayed.id, 'msg_1');
	assert.equal(replayed.type, 'message');
});
