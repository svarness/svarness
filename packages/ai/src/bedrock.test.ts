import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	with_server,
	type CapturedRequest,
	type Frames,
} from './bedrock-fixtures.ts';
import { bedrock } from './bedrock.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	JsonObject,
	JsonValue,
	Model,
	SimpleStreamOptions,
} from './types.ts';
import type { WireObject } from './wire-values.ts';

// No AWS service is contacted: the SDK signs for a loopback HTTP/2 endpoint
// with synthetic credentials, and the test server answers in Bedrock's
// event-stream framing.
process.env.AWS_EC2_METADATA_DISABLED = 'true';

const base_model: Model = {
	id: 'amazon.nova-lite-v1:0',
	name: 'Nova Lite',
	api: 'bedrock-converse-stream',
	provider: 'amazon-bedrock',
	baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com',
	input: ['text', 'image'],
	cost: { input: 0.06, output: 0.24, cacheRead: 0, cacheWrite: 0 },
	reasoning: false,
	contextWindow: 300_000,
	maxTokens: 8192,
};

const claude_model: Model = {
	...base_model,
	id: 'anthropic.claude-sonnet-5',
	name: 'Claude Sonnet 5',
	reasoning: true,
	thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high' },
	maxTokens: 64_000,
};

const env = {
	AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE',
	AWS_SECRET_ACCESS_KEY: 'secret-example',
	AWS_REGION: 'us-east-1',
	AWS_EC2_METADATA_DISABLED: 'true',
};

const context: Context = {
	messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
};

interface Outcome {
	reply: AssistantMessage;
	events: AssistantMessageEvent[];
	requests: CapturedRequest[];
}

async function run(
	frames: Frames,
	options: Partial<SimpleStreamOptions> = {},
	model: Model = base_model,
	request_context: Context = context,
): Promise<Outcome> {
	const events: AssistantMessageEvent[] = [];
	let outcome: Outcome | undefined;

	await with_server(frames, async (base_url, requests) => {
		const reply = await bedrock(
			{ ...model, baseUrl: base_url },
			request_context,
			{ env, ...options },
			(event) => events.push(event),
		);

		outcome = { reply, events, requests };
	});

	if (outcome === undefined)
		throw new Error('server never ran the request');

	return outcome;
}

function text_frames(
	text: string,
): { type: string; payload: WireObject }[] {
	return [
		{ type: 'messageStart', payload: { role: 'assistant' } },
		{
			type: 'contentBlockDelta',
			payload: { contentBlockIndex: 0, delta: { text } },
		},
		{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
		{ type: 'messageStop', payload: { stopReason: 'end_turn' } },
	];
}

// ---------------------------------------------------------------------------
// Text, usage and stop reasons
// ---------------------------------------------------------------------------

void test('bedrock streams text and usage from ConverseStream', async () => {
	const outcome = await run((_body) => [
		{ type: 'messageStart', payload: { role: 'assistant' } },
		{
			type: 'contentBlockDelta',
			payload: { contentBlockIndex: 0, delta: { text: 'Hello' } },
		},
		{
			type: 'contentBlockDelta',
			payload: { contentBlockIndex: 0, delta: { text: ' world' } },
		},
		{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
		{ type: 'messageStop', payload: { stopReason: 'end_turn' } },
		{
			type: 'metadata',
			payload: {
				usage: {
					inputTokens: 12,
					outputTokens: 5,
					totalTokens: 17,
					cacheReadInputTokens: 3,
					cacheWriteInputTokens: 2,
					cacheDetails: [
						{ ttl: '1h', inputTokens: 2 },
						{ ttl: '5m', inputTokens: 1 },
					],
				},
			},
		},
	]);

	const { reply, events, requests } = outcome;

	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.rawStopReason, 'end_turn');
	assert.equal(reply.content.length, 1);
	const text = reply.content[0];
	assert.equal(text.type, 'text');

	if (text.type === 'text') assert.equal(text.text, 'Hello world');

	assert.equal(reply.usage.input, 12);
	assert.equal(reply.usage.output, 5);
	assert.equal(reply.usage.cacheRead, 3);
	assert.equal(reply.usage.cacheWrite, 2);
	assert.equal(reply.usage.cacheWrite1h, 2);
	assert.equal(reply.usage.totalTokens, 17);
	assert.equal(reply.usage.cost.input, (12 * 0.06) / 1e6);
	assert.equal(reply.usage.cost.output, (5 * 0.24) / 1e6);

	assert.deepEqual(
		events.map((event) => event.type),
		['text_start', 'text_delta', 'text_delta', 'text_end'],
	);

	assert.equal(requests.length, 1);
	assert.match(
		requests[0].path,
		/\/model\/amazon\.nova-lite-v1%3A0\/converse-stream$/,
	);
	assert.deepEqual(requests[0].body.messages, [
		{ role: 'user', content: [{ text: 'Hi' }] },
	]);
});

void test('bedrock maps tool_use and parses streamed tool arguments', async () => {
	const outcome = await run((_body) => [
		{ type: 'messageStart', payload: { role: 'assistant' } },
		{
			type: 'contentBlockStart',
			payload: {
				contentBlockIndex: 0,
				start: {
					toolUse: { toolUseId: 'tool-1', name: 'get_weather' },
				},
			},
		},
		{
			type: 'contentBlockDelta',
			payload: {
				contentBlockIndex: 0,
				delta: { toolUse: { input: '{"city":' } },
			},
		},
		{
			type: 'contentBlockDelta',
			payload: {
				contentBlockIndex: 0,
				delta: { toolUse: { input: '"Paris"}' } },
			},
		},
		{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
		{ type: 'messageStop', payload: { stopReason: 'tool_use' } },
	]);

	const { reply, events } = outcome;

	assert.equal(reply.stopReason, 'toolUse');
	const call = reply.content[0];
	assert.equal(call.type, 'toolCall');

	if (call.type === 'toolCall') {
		assert.equal(call.id, 'tool-1');
		assert.equal(call.name, 'get_weather');
		assert.deepEqual(call.arguments, { city: 'Paris' });
	}

	assert.deepEqual(
		events.map((event) => event.type),
		[
			'toolcall_start',
			'toolcall_delta',
			'toolcall_delta',
			'toolcall_end',
		],
	);
});

void test('bedrock maps max_tokens to length', async () => {
	const outcome = await run((_body) => [
		{ type: 'messageStart', payload: { role: 'assistant' } },
		{
			type: 'contentBlockDelta',
			payload: { contentBlockIndex: 0, delta: { text: 'cut' } },
		},
		{ type: 'messageStop', payload: { stopReason: 'max_tokens' } },
	]);

	assert.equal(outcome.reply.stopReason, 'length');
	assert.equal(outcome.reply.rawStopReason, 'max_tokens');
});

void test('bedrock streams signed reasoning', async () => {
	const outcome = await run(
		(_body) => [
			{ type: 'messageStart', payload: { role: 'assistant' } },
			{
				type: 'contentBlockDelta',
				payload: {
					contentBlockIndex: 0,
					delta: { reasoningContent: { text: 'Think. ' } },
				},
			},
			{
				type: 'contentBlockDelta',
				payload: {
					contentBlockIndex: 0,
					delta: {
						reasoningContent: { text: 'More.', signature: 'sig-1' },
					},
				},
			},
			{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
			{ type: 'messageStop', payload: { stopReason: 'end_turn' } },
		],
		{},
		claude_model,
	);

	const block = outcome.reply.content[0];
	assert.equal(block.type, 'thinking');

	if (block.type === 'thinking') {
		assert.equal(block.thinking, 'Think. More.');
		assert.equal(block.signature, 'sig-1');
		assert.equal(block.redacted, undefined);
	}

	assert.deepEqual(
		outcome.events.map((event) => event.type),
		[
			'thinking_start',
			'thinking_delta',
			'thinking_delta',
			'thinking_end',
		],
	);
});

void test('bedrock keeps encrypted reasoning as base64 in signature', async () => {
	const payload = Buffer.from('opaque-bytes').toString('base64');

	const outcome = await run(
		(_body) => [
			{ type: 'messageStart', payload: { role: 'assistant' } },
			{
				type: 'contentBlockDelta',
				payload: {
					contentBlockIndex: 0,
					delta: { reasoningContent: { redactedContent: payload } },
				},
			},
			{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
			{ type: 'messageStop', payload: { stopReason: 'end_turn' } },
		],
		{},
		claude_model,
	);

	const block = outcome.reply.content[0];
	assert.equal(block.type, 'thinking');

	if (block.type === 'thinking') {
		assert.equal(block.redacted, true);
		assert.equal(block.thinking, '[Reasoning redacted]');
		assert.equal(block.signature, payload);
	}
});

// ---------------------------------------------------------------------------
// Request conversion
// ---------------------------------------------------------------------------

void test('bedrock sends tool config and folds system prompt into the request', async () => {
	const request_context: Context = {
		systemPrompt: 'Be brief.',
		tools: [
			{
				name: 'get_weather',
				description: 'Weather lookup',
				parameters: {
					type: 'object',
					properties: { city: { type: 'string' } },
				},
			},
		],
		messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
	};

	const outcome = await run(
		(_body) => text_frames('ok'),
		{ temperature: 0.3, maxTokens: 200, toolChoice: 'auto' },
		base_model,
		request_context,
	);

	const body = outcome.requests[0].body;
	assert.deepEqual(body.system, [{ text: 'Be brief.' }]);

	// SAFETY: the adapter sends inference config members this server reads back.
	const config = body.inferenceConfig as JsonObject;

	assert.equal(config.temperature, 0.3);
	assert.equal(config.maxTokens, 200);

	// SAFETY: the adapter sends the tool spec shape asserted just below.
	const tool_config = body.toolConfig as {
		tools: { toolSpec: { name: string } }[];
		toolChoice: { auto: Record<string, never> };
	};

	assert.equal(tool_config.tools[0].toolSpec.name, 'get_weather');
	assert.deepEqual(tool_config.toolChoice, { auto: {} });
});

void test('bedrock adds prompt cache points only for Claude models', async () => {
	const request_context: Context = {
		systemPrompt: 'Be brief.',
		messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
	};

	const claude = await run(
		(_body) => text_frames('ok'),
		{ cacheRetention: 'short' },
		claude_model,
		request_context,
	);

	const claude_body = claude.requests[0].body;
	assert.deepEqual(claude_body.system, [
		{ text: 'Be brief.' },
		{ cachePoint: { type: 'default' } },
	]);

	// SAFETY: the adapter sends the message list this server records.
	const last_user = (
		claude_body.messages as { content: JsonValue[] }[]
	).at(-1);

	assert.deepEqual(last_user?.content, [
		{ text: 'Hi' },
		{ cachePoint: { type: 'default' } },
	]);

	const nova = await run(
		(_body) => text_frames('ok'),
		{ cacheRetention: 'short' },
		base_model,
		request_context,
	);

	assert.deepEqual(nova.requests[0].body.system, [
		{ text: 'Be brief.' },
	]);

	// SAFETY: the adapter sends the message list this server records.
	const nova_user = (
		nova.requests[0].body.messages as { content: JsonValue[] }[]
	).at(-1);

	assert.deepEqual(nova_user?.content, [{ text: 'Hi' }]);
});

void test('bedrock uses long cache retention TTL for Claude', async () => {
	const outcome = await run(
		(_body) => text_frames('ok'),
		{ cacheRetention: 'long' },
		claude_model,
		{
			systemPrompt: 'Be brief.',
			messages: [{ role: 'user', content: 'Hi', timestamp: 1 }],
		},
	);

	assert.deepEqual(outcome.requests[0].body.system, [
		{ text: 'Be brief.' },
		{ cachePoint: { type: 'default', ttl: '1h' } },
	]);
});

void test('bedrock sends Claude reasoning fields for the requested level', async () => {
	const adaptive = await run(
		(_body) => text_frames('ok'),
		{ reasoning: 'high' },
		claude_model,
	);

	// SAFETY: the adapter sends these reasoning fields as a JSON object.
	const adaptive_fields = adaptive.requests[0].body
		.additionalModelRequestFields as JsonObject;

	assert.deepEqual(adaptive_fields.thinking, {
		type: 'adaptive',
		display: 'summarized',
	});
	assert.deepEqual(adaptive_fields.output_config, { effort: 'high' });

	const budget_model: Model = {
		...claude_model,
		id: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
		name: 'Claude Sonnet 4.5',
	};

	const budget = await run(
		(_body) => text_frames('ok'),
		{ reasoning: 'high' },
		budget_model,
	);

	// SAFETY: the adapter sends these reasoning fields as a JSON object.
	const budget_fields = budget.requests[0].body
		.additionalModelRequestFields as JsonObject;

	assert.deepEqual(budget_fields.thinking, {
		type: 'enabled',
		budget_tokens: 16_384,
		display: 'summarized',
	});
	assert.deepEqual(budget_fields.anthropic_beta, [
		'interleaved-thinking-2025-05-14',
	]);

	const capped = await run(
		(_body) => text_frames('ok'),
		{ reasoning: 'high', maxTokens: 4096 },
		budget_model,
	);

	assert.deepEqual(capped.requests[0].body.inferenceConfig, {
		maxTokens: 4096,
	});
	assert.deepEqual(
		capped.requests[0].body.additionalModelRequestFields,
		{
			thinking: {
				type: 'enabled',
				budget_tokens: 4096 - 1024,
				display: 'summarized',
			},
			anthropic_beta: ['interleaved-thinking-2025-05-14'],
		},
	);

	const short = await run(
		(_body) => text_frames('ok'),
		{ reasoning: 'high', maxTokens: 1024 },
		budget_model,
	);

	assert.equal(
		short.requests[0].body.additionalModelRequestFields,
		undefined,
	);
});

void test('bedrock sends flat reasoning_effort for non-Claude, non-GPT models', async () => {
	const reasoning_model: Model = {
		...base_model,
		id: 'moonshotai.kimi-k3',
		name: 'Kimi K3',
		reasoning: true,
		thinkingLevelMap: { low: 'low', high: 'high' },
	};

	const outcome = await run(
		(_body) => text_frames('ok'),
		{ reasoning: 'high' },
		reasoning_model,
	);

	assert.deepEqual(
		outcome.requests[0].body.additionalModelRequestFields,
		{
			reasoning_effort: 'high',
		},
	);
});

void test('bedrock gives onPayload a chance to change the command input', async () => {
	const outcome = await run((_body) => text_frames('ok'), {
		onPayload: (payload) => {
			// SAFETY: `onPayload` is handed the request the adapter built.
			const input = payload as JsonObject;

			return {
				...input,
				inferenceConfig: {
					// SAFETY: the payload carries the inference config just built.
					...(input.inferenceConfig as JsonObject),
					maxTokens: 42,
				},
			};
		},
	});

	// SAFETY: the request body records the inference config sent.
	assert.equal(
		(
			outcome.requests[0].body.inferenceConfig as {
				maxTokens: number;
			}
		).maxTokens,
		42,
	);
});

void test('bedrock forwards caller headers to the signed request', async () => {
	const outcome = await run((_body) => text_frames('ok'), {
		headers: { 'x-test-header': 'yes' },
	});

	assert.equal(outcome.requests[0].headers['x-test-header'], 'yes');
});

void test('bedrock reports the HTTP response to onResponse', async () => {
	const responses: {
		status: number;
		headers: Record<string, string>;
	}[] = [];

	await run(
		(_body) => text_frames('ok'),
		{
			onResponse: (response) => {
				responses.push(response);
			},
		},
		base_model,
		context,
	);

	assert.equal(responses.length, 1);
	assert.equal(responses[0].status, 200);
});

void test('bedrock uses a bearer token when an API key is present', async () => {
	const outcome = await run((_body) => text_frames('ok'), {
		apiKey: 'bedrock-token',
	});

	assert.equal(
		outcome.requests[0].headers.authorization,
		'Bearer bedrock-token',
	);
});

// ---------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------

void test('bedrock rejects a custom fetch', async () => {
	// SAFETY: the adapter only compares this against `globalThis.fetch` before
	// rejecting, so the response value is never used.
	const custom_fetch = (async () => new Response()) as typeof fetch;

	await assert.rejects(
		bedrock(
			base_model,
			context,
			{ env, fetch: custom_fetch },
			() => {},
		),
		/Custom fetch is not supported/,
	);
});

void test('bedrock surfaces a stream exception event', async () => {
	await assert.rejects(
		run((_body) => [
			{ type: 'messageStart', payload: { role: 'assistant' } },
			{
				type: 'throttlingException',
				payload: { message: 'slow down' },
			},
		]),
		/Throttling error: slow down/,
	);
});

void test('bedrock fails when the stream has no stop reason', async () => {
	await assert.rejects(
		run((_body) => [
			{ type: 'messageStart', payload: { role: 'assistant' } },
		]),
		/ended without a stop reason/,
	);
});
