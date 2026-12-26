/**
 * Behaviour tests for the pi-messages adapter the Radius gateway speaks.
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
import { radius } from './radius.ts';
import { make_stream } from './stream.ts';
import type { Context, JsonObject, Model, Usage } from './types.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const base_model: Model = {
	id: 'claude-fable-5',
	name: 'Claude Fable 5',
	api: 'pi-messages',
	provider: 'radius',
	baseUrl: 'https://radius.pi.dev/v1',
	input: ['text', 'image'],
	cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
	reasoning: true,
	contextWindow: 1_000_000,
	maxTokens: 128_000,
};

const context: Context = {
	messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
};

const usage = {
	input: 10,
	output: 4,
	cacheRead: 2,
	cacheWrite: 0,
	totalTokens: 16,
	cost: {
		input: 0.0001,
		output: 0.0002,
		cacheRead: 0.000002,
		cacheWrite: 0,
		total: 0.000302,
	},
} satisfies Usage;

const run = adapter_runner(radius, base_model, 'radius-key');

/** The events the gateway sends, serialized one per SSE frame. */
function frames_of(events: JsonObject[]): string[] {
	return events.map((event) => `data: ${JSON.stringify(event)}\n\n`);
}

/** The request options the gateway receives. */
const sent_options = v.looseObject({
	cacheRetention: v.optional(v.string()),
});

// ---------------------------------------------------------------------------
// Event conversion
// ---------------------------------------------------------------------------

void test('pi-messages converts serialized events into harness events', async () => {
	const frames = frames_of([
		{ type: 'start' },
		{ type: 'thinking_start', contentIndex: 0 },
		{ type: 'thinking_delta', contentIndex: 0, delta: 'Hmm. ' },
		{ type: 'thinking_delta', contentIndex: 0, delta: 'Yes.' },
		{
			type: 'thinking_end',
			contentIndex: 0,
			content: 'Hmm. Yes.',
			contentSignature: 'sig-1',
		},
		{ type: 'text_start', contentIndex: 1 },
		{ type: 'text_delta', contentIndex: 1, delta: 'Hello' },
		{ type: 'text_delta', contentIndex: 1, delta: ' world' },
		{
			type: 'text_end',
			contentIndex: 1,
			content: 'Hello world',
			contentSignature: 'sig-2',
		},
		{
			type: 'done',
			reason: 'stop',
			usage,
			responseId: 'resp-1',
			responseModel: 'claude-fable-5-20260101',
			providerThinkingLevel: 'high',
		},
	]);

	const { reply, events } = await run(context, frames);

	assert.equal(reply.content.length, 2);
	const thinking = reply.content[0];
	assert.equal(thinking.type, 'thinking');

	if (thinking.type === 'thinking') {
		assert.equal(thinking.thinking, 'Hmm. Yes.');
		assert.equal(thinking.thinkingSignature, 'sig-1');
	}

	const text = reply.content[1];
	assert.equal(text.type, 'text');

	if (text.type === 'text') {
		assert.equal(text.text, 'Hello world');
		assert.equal(text.textSignature, 'sig-2');
	}

	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.responseId, 'resp-1');
	assert.equal(reply.responseModel, 'claude-fable-5-20260101');
	assert.equal(reply.providerThinkingLevel, 'high');
	assert.deepEqual(reply.usage, usage);

	assert.deepEqual(
		events.map((event) => event.type),
		[
			'thinking_start',
			'thinking_delta',
			'thinking_delta',
			'thinking_end',
			'text_start',
			'text_delta',
			'text_delta',
			'text_end',
		],
	);
});

void test('pi-messages reply is reachable through make_stream', async () => {
	const frames = frames_of([
		{ type: 'text_start', contentIndex: 0 },
		{ type: 'text_delta', contentIndex: 0, delta: 'ok' },
		{ type: 'text_end', contentIndex: 0, content: 'ok' },
		{ type: 'done', reason: 'stop', usage },
	]);

	const client = fake_client(frames);

	const stream = make_stream(base_model, (emit) =>
		radius(
			base_model,
			context,
			{ apiKey: 'radius-key', fetch: client.fetch_function },
			emit,
		),
	);

	await assert_text_stream(stream);
});

void test('pi-messages parses streamed tool arguments', async () => {
	const frames = frames_of([
		{
			type: 'toolcall_start',
			contentIndex: 0,
			id: 'call-1',
			toolName: 'get_weather',
		},
		{ type: 'toolcall_delta', contentIndex: 0, delta: '{"city":' },
		{ type: 'toolcall_delta', contentIndex: 0, delta: '"Paris"}' },
		{ type: 'done', reason: 'toolUse', usage },
	]);

	const { reply, events } = await run(context, frames);

	assert.equal(reply.stopReason, 'toolUse');
	const call = reply.content[0];
	assert.equal(call.type, 'toolCall');

	if (call.type === 'toolCall') {
		assert.equal(call.id, 'call-1');
		assert.equal(call.name, 'get_weather');
		assert.deepEqual(call.arguments, { city: 'Paris' });
	}

	assert.deepEqual(
		events.map((event) => event.type),
		['toolcall_start', 'toolcall_delta', 'toolcall_delta'],
	);
});

void test('pi-messages treats the terminal toolCall as authoritative', async () => {
	const frames = frames_of([
		{
			type: 'toolcall_start',
			contentIndex: 0,
			id: 'call-1',
			toolName: 'get_weather',
		},
		{ type: 'toolcall_delta', contentIndex: 0, delta: '{"city":' },
		{
			type: 'toolcall_end',
			contentIndex: 0,
			toolCall: {
				type: 'toolCall',
				id: 'call-1',
				name: 'get_weather',
				arguments: { city: 'Paris' },
			},
		},
		{ type: 'done', reason: 'toolUse', usage },
	]);

	const { reply } = await run(context, frames);
	const call = reply.content[0];
	assert.equal(call.type, 'toolCall');

	if (call.type === 'toolCall')
		assert.deepEqual(call.arguments, { city: 'Paris' });
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

void test('pi-messages rejects an out-of-range content index', async () => {
	await assert.rejects(
		run(
			context,
			frames_of([
				{ type: 'text_delta', contentIndex: 3, delta: 'x' },
			]),
		),
		/Invalid contentIndex 3 in pi-messages text_delta event/,
	);
});

void test('pi-messages reports a backend error event', async () => {
	await assert.rejects(
		run(
			context,
			frames_of([
				{
					type: 'error',
					reason: 'error',
					usage,
					errorMessage: 'policy rejected the request',
				},
			]),
		),
		/policy rejected the request/,
	);
});

void test('pi-messages maps an aborted error event to AbortError', async () => {
	await assert.rejects(
		run(
			context,
			frames_of([
				{
					type: 'error',
					reason: 'aborted',
					usage,
					errorMessage: 'stopped',
				},
			]),
		),
		{ name: 'AbortError' },
	);
});

void test('pi-messages requires a terminal event', async () => {
	await assert.rejects(
		run(
			context,
			frames_of([{ type: 'text_start', contentIndex: 0 }]),
		),
		/stream ended without a terminal event/,
	);
});

// ---------------------------------------------------------------------------
// Request shape
// ---------------------------------------------------------------------------

void test('pi-messages sends context and options to /messages', async () => {
	const { requests } = await run(
		context,
		frames_of([
			{ type: 'text_start', contentIndex: 0 },
			{ type: 'text_delta', contentIndex: 0, delta: 'ok' },
			{ type: 'done', reason: 'stop', usage },
		]),
		{
			temperature: 0.4,
			maxTokens: 512,
			reasoning: 'medium',
			sessionId: 'sess-7',
			toolChoice: 'auto',
			env: { PI_CACHE_RETENTION: 'long' },
		},
	);

	const [request] = requests;

	assert.equal(request.url, 'https://radius.pi.dev/v1/messages');
	assert.equal(
		request.headers.get('authorization'),
		'Bearer radius-key',
	);
	assert.equal(request.headers.get('accept'), 'text/event-stream');
	assert.equal(request.body.model, 'claude-fable-5');
	assert.deepEqual(request.body.context, context);
	assert.deepEqual(request.body.options, {
		temperature: 0.4,
		maxTokens: 512,
		reasoning: 'medium',
		cacheRetention: 'long',
		sessionId: 'sess-7',
		toolChoice: 'auto',
	});
});

void test('pi-messages keeps an explicit cache retention', async () => {
	const { requests } = await run(
		context,
		frames_of([{ type: 'done', reason: 'stop', usage }]),
		{ cacheRetention: 'none', env: { PI_CACHE_RETENTION: 'long' } },
	);

	const options = v.parse(sent_options, requests[0].body.options);

	assert.equal(options.cacheRetention, 'none');
});

void test('pi-messages trims trailing slashes from the base URL', async () => {
	const { requests } = await run(
		context,
		frames_of([{ type: 'done', reason: 'stop', usage }]),
		{
			model: { ...base_model, baseUrl: 'https://radius.pi.dev/v1/' },
		},
	);

	assert.equal(requests[0].url, 'https://radius.pi.dev/v1/messages');
});

void test('pi-messages requires an api key', async () => {
	await assert.rejects(
		radius(
			base_model,
			context,
			{ fetch: fake_client([]).fetch_function },
			() => {},
		),
		/No API key provided for provider "radius"/,
	);
});

void test('pi-messages surfaces an HTTP error', async () => {
	await assert.rejects(
		run(
			context,
			() =>
				new Response(JSON.stringify({ error: 'nope' }), {
					status: 401,
					headers: { 'content-type': 'application/json' },
				}),
		),
		/HTTP 401/,
	);
});

void test('pi-messages ignores a [DONE] sentinel', async () => {
	const frames = [
		...frames_of([{ type: 'done', reason: 'stop', usage }]),
		'data: [DONE]\n\n',
	];

	const { reply } = await run(context, frames);

	assert.equal(reply.stopReason, 'stop');
});
