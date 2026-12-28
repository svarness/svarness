/**
 * Behaviour tests for the Google Gemini and Google Vertex AI adapters.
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
	fake_client,
	type CapturedRequest,
} from './adapter-fixtures.ts';
import { google } from './google.ts';
import { builtin_models } from './runtime.ts';
import { make_stream } from './stream.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	JsonObject,
	Model,
} from './types.ts';
import { wire_object, type WireObject } from './wire-values.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const gemini_base: Model = {
	id: 'gemini-2.5-flash',
	name: 'Gemini 2.5 Flash',
	api: 'google-generative-ai',
	provider: 'google',
	baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
	input: ['text', 'image'],
	cost: { input: 0.3, output: 2.5, cacheRead: 0.075, cacheWrite: 0 },
	reasoning: true,
	thinkingLevelMap: { low: 'low', medium: 'medium', high: 'high' },
	contextWindow: 1048576,
	maxTokens: 65536,
};

const vertex_base: Model = {
	id: 'gemini-3.5-flash',
	name: 'Gemini 3.5 Flash',
	api: 'google-vertex',
	provider: 'google-vertex',
	baseUrl: 'https://{location}-aiplatform.googleapis.com',
	input: ['text', 'image'],
	cost: { input: 0.3, output: 2.5, cacheRead: 0.075, cacheWrite: 0 },
	reasoning: true,
	thinkingLevelMap: {
		off: null,
		minimal: null,
		low: 'low',
		medium: 'medium',
		high: 'high',
		xhigh: null,
		max: null,
	},
	contextWindow: 1048576,
	maxTokens: 65536,
};

function gemini_model(overrides: Partial<Model> = {}): Model {
	return { ...gemini_base, ...overrides };
}

const usage = {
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
};

function vertex_model(overrides: Partial<Model> = {}): Model {
	return { ...vertex_base, ...overrides };
}

function chunk(payload: JsonObject): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

function parts_chunk(parts: JsonObject[]): string {
	return chunk({ candidates: [{ content: { parts } }] });
}

function finish_chunk(
	reason: string,
	extra: JsonObject = {},
): string {
	return chunk({ candidates: [{ finishReason: reason }], ...extra });
}

const run = adapter_runner(google, gemini_base, 'test-key');

const user_context = (text = 'hello'): Context => ({
	messages: [{ role: 'user', content: text, timestamp: 0 }],
});

const lookup_tool = {
	name: 'lookup',
	description: 'Look up a city',
	parameters: {
		type: 'object',
		properties: { city: { type: 'string' } },
		required: ['city'],
	},
};

function text_of(reply: AssistantMessage): string {
	return reply.content
		.map((block) => (block.type === 'text' ? block.text : ''))
		.join('');
}

/** Read a request member the adapter wrote as one JSON object. */
function wire_member<T>(value: T, label: string): WireObject {
	const parsed = v.safeParse(wire_object, value);

	assert.ok(
		parsed.success,
		`the request ${label} should be an object`,
	);

	return parsed.output;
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

/** The thinking config a request sent, for an exact comparison. */
function thinking_config(request: CapturedRequest): WireObject {
	const config = wire_member(
		request.body.generationConfig,
		'generationConfig',
	);

	return wire_member(config.thinkingConfig, 'thinkingConfig');
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

void test('sends the Gemini request shape', async () => {
	const { requests, reply } = await run(
		{
			systemPrompt: 'you are terse',
			messages: [{ role: 'user', content: 'hello', timestamp: 0 }],
			tools: [lookup_tool],
		},
		[parts_chunk([{ text: 'hi' }]), finish_chunk('STOP')],
		{
			maxTokens: 2048,
			temperature: 0.2,
			samplingParams: { topP: 0.9 },
		},
	);

	const request = requests[0];

	assert.equal(
		request.url,
		'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
	);
	assert.equal(request.headers.get('x-goog-api-key'), 'test-key');
	assert.equal(request.headers.get('accept'), 'text/event-stream');
	assert.equal(
		request.headers.get('content-type'),
		'application/json',
	);

	assert.deepEqual(request.body.contents, [
		{ role: 'user', parts: [{ text: 'hello' }] },
	]);
	assert.deepEqual(request.body.systemInstruction, {
		parts: [{ text: 'you are terse' }],
	});
	assert.deepEqual(request.body.tools, [
		{
			functionDeclarations: [
				{
					name: 'lookup',
					description: 'Look up a city',
					parametersJsonSchema: lookup_tool.parameters,
				},
			],
		},
	]);
	// No tool choice was asked for, so the provider default stays.
	assert.equal(request.body.toolConfig, undefined);
	assert.deepEqual(request.body.generationConfig, {
		temperature: 0.2,
		maxOutputTokens: 2048,
		thinkingConfig: { thinkingBudget: 0 },
		topP: 0.9,
	});

	assert.equal(text_of(reply), 'hi');
	assert.equal(reply.stopReason, 'stop');
});

void test('sends the tool-calling mode the request asks for', async () => {
	const context: Context = { messages: [], tools: [lookup_tool] };
	const frames = [finish_chunk('STOP')];

	const auto = await run(context, frames, { toolChoice: 'auto' });
	assert.deepEqual(auto.requests[0].body.toolConfig, {
		functionCallingConfig: { mode: 'AUTO' },
	});

	const none = await run(context, frames, { toolChoice: 'none' });
	assert.deepEqual(none.requests[0].body.toolConfig, {
		functionCallingConfig: { mode: 'NONE' },
	});

	// Gemini 3+ enforces required parameters in validated mode.
	const strict_tool = {
		...lookup_tool,
		constrainedSampling: {
			type: 'json_schema',
			strict: 'require',
		} as const,
	};

	const strict = await run(
		{ messages: [], tools: [strict_tool] },
		frames,
		{ model: vertex_base },
	);

	assert.deepEqual(strict.requests[0].body.toolConfig, {
		functionCallingConfig: { mode: 'VALIDATED' },
	});

	// Gemini 2.5 has no validated mode: the default stays.
	const older = await run(
		{ messages: [], tools: [strict_tool] },
		frames,
		{ model: gemini_base },
	);

	assert.equal(older.requests[0].body.toolConfig, undefined);
});

void test('sends tool schemas with const rewritten to enum', async () => {
	const { requests } = await run(
		{
			messages: [],
			tools: [
				{
					name: 'set_mode',
					description: 'Set the mode',
					parameters: {
						type: 'object',
						properties: {
							mode: { const: 'fast' },
							level: { const: 3 },
							nested: {
								const: 'kept',
								properties: { inner: { const: 'also' } },
							},
						},
					},
				},
			],
		},
		[finish_chunk('STOP')],
	);

	const [tool] = wire_list(requests[0].body.tools, 'tools');

	const declarations = wire_list(
		tool.functionDeclarations,
		'functionDeclarations',
	);

	assert.deepEqual(declarations[0].parametersJsonSchema, {
		type: 'object',
		properties: {
			mode: { enum: ['fast'] },
			level: { enum: [3] },
			nested: {
				enum: ['kept'],
				properties: { inner: { enum: ['also'] } },
			},
		},
	});
});

void test('uses a custom Gemini base as given and appends the version only when missing', async () => {
	const with_version = await run(
		user_context(),
		[finish_chunk('STOP')],
		{
			model: gemini_model({
				baseUrl: 'http://127.0.0.1:9/proxy/v1beta',
			}),
		},
	);

	assert.equal(
		with_version.requests[0].url,
		'http://127.0.0.1:9/proxy/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
	);

	const without_version = await run(
		user_context(),
		[finish_chunk('STOP')],
		{
			model: gemini_model({ baseUrl: 'http://127.0.0.1:9/proxy/' }),
		},
	);

	assert.equal(
		without_version.requests[0].url,
		'http://127.0.0.1:9/proxy/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse',
	);
});

void test('sends a Vertex access token as a Bearer header on the project path', async () => {
	const { requests } = await run(
		user_context(),
		[finish_chunk('STOP')],
		{
			model: vertex_base,
			apiKey: 'ya29.synthetic-access-token',
			env: {
				GOOGLE_CLOUD_PROJECT: 'proj-synthetic',
				GOOGLE_CLOUD_LOCATION: 'europe-west4',
			},
		},
	);

	const request = requests[0];

	assert.equal(
		request.url,
		'https://europe-west4-aiplatform.googleapis.com/v1/projects/proj-synthetic/locations/europe-west4/publishers/google/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
	);
	assert.equal(
		request.headers.get('authorization'),
		'Bearer ya29.synthetic-access-token',
	);
	assert.equal(request.headers.get('x-goog-api-key'), null);
});

void test('sends a Vertex API key on the collection path', async () => {
	const regional = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_base,
		apiKey: 'synthetic-vertex-key',
		env: { GOOGLE_CLOUD_LOCATION: 'us-central1' },
	});

	assert.equal(
		regional.requests[0].url,
		'https://us-central1-aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
	);
	assert.equal(
		regional.requests[0].headers.get('x-goog-api-key'),
		'synthetic-vertex-key',
	);
	assert.equal(
		regional.requests[0].headers.get('authorization'),
		null,
	);

	// `global` and an unknown location both mean the location-less host.
	const global = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_base,
		apiKey: 'synthetic-vertex-key',
		env: { GOOGLE_CLOUD_LOCATION: 'global' },
	});

	assert.equal(
		global.requests[0].url,
		'https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
	);
});

void test('honours a declared Vertex auth mode on a custom base', async () => {
	const bearer = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_model({
			baseUrl: 'http://127.0.0.1:9/vertex/v1',
			compat: { vertexAuth: 'access-token' },
		}),
		apiKey: 'proxy-token',
		env: {
			GOOGLE_CLOUD_PROJECT: 'proj-synthetic',
			GOOGLE_CLOUD_LOCATION: 'global',
		},
	});

	assert.equal(
		bearer.requests[0].url,
		'http://127.0.0.1:9/vertex/v1/projects/proj-synthetic/locations/global/publishers/google/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
	);
	assert.equal(
		bearer.requests[0].headers.get('authorization'),
		'Bearer proxy-token',
	);

	const keyed = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_model({
			baseUrl: 'http://127.0.0.1:9/vertex/v1',
			compat: { vertexAuth: 'api-key' },
		}),
		apiKey: 'ya29.looks-like-a-token',
	});

	assert.equal(
		keyed.requests[0].url,
		'http://127.0.0.1:9/vertex/v1/publishers/google/models/gemini-3.5-flash:streamGenerateContent?alt=sse',
	);
	assert.equal(
		keyed.requests[0].headers.get('x-goog-api-key'),
		'ya29.looks-like-a-token',
	);
});

void test('rejects an unknown Vertex auth mode instead of guessing', async () => {
	await assert.rejects(
		run(user_context(), [finish_chunk('STOP')], {
			model: vertex_model({
				compat: { vertexAuth: 'service-account' },
			}),
			apiKey: 'test-key',
		}),
		/Unsupported Google Vertex auth mode/,
	);
});

void test('rejects a Vertex access token with no project instead of guessing one', async () => {
	const saved = process.env.GOOGLE_CLOUD_PROJECT;
	delete process.env.GOOGLE_CLOUD_PROJECT;

	try {
		const client = fake_client([finish_chunk('STOP')]);

		await assert.rejects(
			google(
				vertex_base,
				user_context(),
				{
					apiKey: 'ya29.synthetic',
					fetch: client.fetch_function,
					env: { GOOGLE_CLOUD_LOCATION: 'global' },
				},
				() => {},
			),
			/project id/,
		);
		assert.equal(client.requests.length, 0);
	} finally {
		if (saved !== undefined) process.env.GOOGLE_CLOUD_PROJECT = saved;
	}
});

void test('rejects without an API key', async () => {
	await assert.rejects(
		google(
			gemini_base,
			user_context(),
			{ fetch: fake_client([]).fetch_function },
			() => {},
		),
		/No API key for provider: google/,
	);
});

void test('applies onPayload and merges headers', async () => {
	const { requests } = await run(
		user_context(),
		[finish_chunk('STOP')],
		{
			model: gemini_model({ headers: { 'x-model': 'tag' } }),
			headers: { 'x-request': 'tag', accept: null },
			onPayload: (payload) => ({
				...payload,
				safetySettings: [],
			}),
		},
	);

	const request = requests[0];

	assert.equal(request.headers.get('x-model'), 'tag');
	assert.equal(request.headers.get('x-request'), 'tag');
	assert.equal(request.headers.get('accept'), null);
	assert.deepEqual(request.body.safetySettings, []);
});

// ---------------------------------------------------------------------------
// Reasoning
// ---------------------------------------------------------------------------

void test('maps reasoning onto thinkingBudget for 2.5 models', async () => {
	const high = await run(user_context(), [finish_chunk('STOP')], {
		reasoning: 'high',
	});

	assert.deepEqual(thinking_config(high.requests[0]), {
		includeThoughts: true,
		thinkingBudget: 24576,
	});

	const custom = await run(user_context(), [finish_chunk('STOP')], {
		reasoning: 'high',
		thinkingBudgets: { high: 4096 },
	});

	assert.deepEqual(thinking_config(custom.requests[0]), {
		includeThoughts: true,
		thinkingBudget: 4096,
	});

	// `minimal` is offered by this model, so it keeps its documented budget.
	const minimal = await run(user_context(), [finish_chunk('STOP')], {
		reasoning: 'minimal',
	});

	assert.deepEqual(thinking_config(minimal.requests[0]), {
		includeThoughts: true,
		thinkingBudget: 128,
	});

	// A level the model does not offer is clamped to one it does.
	const clamped = await run(user_context(), [finish_chunk('STOP')], {
		reasoning: 'xhigh',
	});

	assert.deepEqual(thinking_config(clamped.requests[0]), {
		includeThoughts: true,
		thinkingBudget: 24576,
	});
});

void test('maps reasoning onto thinkingLevel for Gemini 3 and later', async () => {
	const low = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_base,
		reasoning: 'low',
		env: { GOOGLE_CLOUD_LOCATION: 'global' },
	});

	assert.deepEqual(thinking_config(low.requests[0]), {
		includeThoughts: true,
		thinkingLevel: 'LOW',
	});

	// `minimal` maps to null on this model, so it clamps up to `low`.
	const clamped = await run(user_context(), [finish_chunk('STOP')], {
		model: vertex_base,
		reasoning: 'minimal',
		env: { GOOGLE_CLOUD_LOCATION: 'global' },
	});

	assert.deepEqual(thinking_config(clamped.requests[0]), {
		includeThoughts: true,
		thinkingLevel: 'LOW',
	});

	const extended = await run(user_context(), [finish_chunk('STOP')], {
		model: gemini_model({
			id: 'gemini-4-carbon',
			thinkingLevelMap: {
				low: 'low',
				medium: 'medium',
				high: 'high',
				xhigh: 'xhigh',
			},
		}),
		reasoning: 'xhigh',
	});

	assert.deepEqual(thinking_config(extended.requests[0]), {
		includeThoughts: true,
		thinkingLevel: 'XHIGH',
	});
});

void test('sends native thinking levels for Google Gemini Helium', async () => {
	const model = builtin_models().get_model('google', 'gemini-helium');

	assert.ok(model);

	const frames = [finish_chunk('STOP')];

	for (const reasoning of [
		'high',
		'minimal',
		'low',
		'medium',
		'xhigh',
	] as const) {
		const { requests } = await run(user_context(), frames, {
			model,
			reasoning,
		});

		assert.deepEqual(thinking_config(requests[0]), {
			includeThoughts: true,
			thinkingLevel: reasoning.toUpperCase(),
		});
	}

	const disabled = await run(user_context(), frames, { model });

	assert.deepEqual(thinking_config(disabled.requests[0]), {
		thinkingLevel: 'MINIMAL',
	});
});

void test('sends no thinking config for a model without reasoning', async () => {
	const { requests } = await run(
		user_context(),
		[finish_chunk('STOP')],
		{
			model: gemini_model({ reasoning: false }),
			reasoning: 'high',
		},
	);

	assert.equal(requests[0].body.generationConfig, undefined);
});

// ---------------------------------------------------------------------------
// Transcript conversion
// ---------------------------------------------------------------------------

void test('replays the transcript in the Gemini shape', async () => {
	const signature = 'AAAA';

	const { requests } = await run(
		{
			messages: [
				{ role: 'system', content: 'prompt', timestamp: 0 },
				{
					role: 'user',
					content: [
						{ type: 'text', text: 'look at this' },
						{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
					],
					timestamp: 0,
				},
				{
					role: 'assistant',
					api: 'google-vertex',
					provider: 'google-vertex',
					model: 'gemini-3.5-flash',
					content: [
						{
							type: 'thinking',
							thinking: 'pondering',
							signature,
						},
						{
							type: 'text',
							text: 'the answer',
							signature,
						},
						{
							type: 'toolCall',
							id: 'call_a',
							name: 'lookup',
							arguments: { city: 'Oslo' },
							signature,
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
				},
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [
						{ type: 'text', text: 'oslo' },
						{ type: 'image', data: 'BBBB', mimeType: 'image/png' },
					],
					isError: false,
					timestamp: 0,
				},
				{
					role: 'toolResult',
					toolCallId: 'call_b',
					toolName: 'lookup',
					content: [{ type: 'text', text: 'failed' }],
					isError: true,
					timestamp: 0,
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: vertex_base, env: { GOOGLE_CLOUD_LOCATION: 'global' } },
	);

	const contents = wire_list(requests[0].body.contents, 'contents');

	assert.deepEqual(requests[0].body.systemInstruction, {
		parts: [{ text: 'prompt' }],
	});
	assert.deepEqual(contents[0], {
		role: 'user',
		parts: [
			{ text: 'look at this' },
			{ inlineData: { mimeType: 'image/png', data: 'AAAA' } },
		],
	});
	assert.deepEqual(contents[1], {
		role: 'model',
		parts: [
			{
				thought: true,
				text: 'pondering',
				thoughtSignature: signature,
			},
			{ text: 'the answer', thoughtSignature: signature },
			{
				functionCall: {
					name: 'lookup',
					args: { city: 'Oslo' },
					id: 'call_a',
				},
				thoughtSignature: signature,
			},
		],
	});
	// Both results of the turn share one user turn; Gemini 3+ takes the image
	// inside the function response.
	assert.deepEqual(contents[2], {
		role: 'user',
		parts: [
			{
				functionResponse: {
					name: 'lookup',
					response: { output: 'oslo' },
					parts: [
						{ inlineData: { mimeType: 'image/png', data: 'BBBB' } },
					],
					id: 'call_a',
				},
			},
			{
				functionResponse: {
					name: 'lookup',
					response: { error: 'failed' },
					id: 'call_b',
				},
			},
		],
	});
	assert.equal(contents.length, 3);
});

void test("drops another model's thinking but keeps the reply and its tool round", async () => {
	const { requests } = await run(
		{
			messages: [
				{ role: 'user', content: 'where is Oslo?', timestamp: 0 },
				{
					role: 'assistant',
					api: 'anthropic-messages',
					provider: 'anthropic',
					model: 'claude-sonnet-4-5',
					content: [
						{
							type: 'thinking',
							thinking: 'the user wants the lookup',
							signature: 'c2ln',
						},
						{ type: 'text', text: 'looking it up' },
						{
							type: 'toolCall',
							id: 'toolu_1',
							name: 'lookup',
							arguments: { city: 'Oslo' },
							signature: 'c2ln',
						},
					],
					usage,
					stopReason: 'toolUse',
					timestamp: 0,
				},
				{
					role: 'toolResult',
					toolCallId: 'toolu_1',
					toolName: 'lookup',
					content: [{ type: 'text', text: 'oslo' }],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: vertex_base, env: { GOOGLE_CLOUD_LOCATION: 'global' } },
	);

	// The thinking is not replayed as a text part the new model would read as
	// its own reply; the text, the tool call and its result stay.
	const contents = wire_list(requests[0].body.contents, 'contents');

	assert.deepEqual(contents[1], {
		role: 'model',
		parts: [
			{ text: 'looking it up' },
			{
				functionCall: {
					name: 'lookup',
					args: { city: 'Oslo' },
					id: 'toolu_1',
				},
			},
		],
	});
	assert.deepEqual(contents[2], {
		role: 'user',
		parts: [
			{
				functionResponse: {
					name: 'lookup',
					response: { output: 'oslo' },
					id: 'toolu_1',
				},
			},
		],
	});
	assert.equal(contents.length, 3);
});

void test('drops a signature from another api of the same provider and model', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'assistant',
					api: 'google-generative-ai',
					provider: vertex_base.provider,
					model: vertex_base.id,
					content: [
						{
							type: 'thinking',
							thinking: 'other api',
							signature: 'AAAA',
						},
						{ type: 'text', text: 'answer', signature: 'AAAA' },
					],
					usage,
					stopReason: 'stop',
					timestamp: 0,
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: vertex_base, env: { GOOGLE_CLOUD_LOCATION: 'global' } },
	);

	assert.deepEqual(
		wire_list(requests[0].body.contents, 'contents')[0],
		{
			role: 'model',
			parts: [{ text: 'answer' }],
		},
	);
});

void test('puts tool images in a separate turn for a 2.5 model', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [
						{ type: 'text', text: 'see image' },
						{ type: 'image', data: 'BBBB', mimeType: 'image/png' },
					],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: gemini_base },
	);

	assert.deepEqual(requests[0].body.contents, [
		{
			role: 'user',
			parts: [
				{
					functionResponse: {
						name: 'lookup',
						response: { output: 'see image' },
					},
				},
			],
		},
		{
			role: 'user',
			parts: [
				{ text: 'Tool result image:' },
				{ inlineData: { mimeType: 'image/png', data: 'BBBB' } },
			],
		},
	]);
});

void test('leaves out a tool image the model cannot read', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'toolResult',
					toolCallId: 'call_a',
					toolName: 'lookup',
					content: [
						{ type: 'image', data: 'BBBB', mimeType: 'image/png' },
					],
					isError: false,
					timestamp: 0,
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: gemini_model({ input: ['text'] }) },
	);

	assert.deepEqual(requests[0].body.contents, [
		{
			role: 'user',
			parts: [
				{
					functionResponse: {
						name: 'lookup',
						response: {
							output:
								'(tool image omitted: model does not support images)',
						},
					},
				},
			],
		},
	]);
});

void test('normalizes a tool call id for a model that requires one', async () => {
	const { requests } = await run(
		{
			messages: [
				{
					role: 'assistant',
					api: 'google-vertex',
					provider: 'google-vertex',
					model: 'gemini-3.5-flash',
					content: [
						{
							type: 'toolCall',
							id: 'call|with spaces',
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
				},
			],
		},
		[finish_chunk('STOP')],
		{ model: vertex_base, env: { GOOGLE_CLOUD_LOCATION: 'global' } },
	);

	assert.deepEqual(
		wire_list(requests[0].body.contents, 'contents')[0],
		{
			role: 'model',
			parts: [
				{
					functionCall: {
						name: 'lookup',
						args: { city: 'Oslo' },
						id: 'call_with_spaces',
					},
				},
			],
		},
	);
});

// ---------------------------------------------------------------------------
// Streams
// ---------------------------------------------------------------------------

void test('streams text, usage and the response id', async () => {
	const { reply, events } = await run(user_context(), [
		parts_chunk([{ text: 'Hel' }]),
		parts_chunk([{ text: 'lo' }]),
		finish_chunk('STOP', {
			responseId: 'resp_1',
			modelVersion: 'gemini-2.5-flash-001',
			usageMetadata: {
				promptTokenCount: 17,
				cachedContentTokenCount: 5,
				candidatesTokenCount: 4,
				thoughtsTokenCount: 6,
				totalTokenCount: 27,
			},
		}),
	]);

	assert.equal(text_of(reply), 'Hello');
	assert.equal(reply.stopReason, 'stop');
	assert.equal(reply.rawStopReason, 'STOP');
	assert.equal(reply.responseId, 'resp_1');
	assert.equal(reply.responseModel, 'gemini-2.5-flash-001');

	// input excludes the cached prefix; reasoning is a reported subset of output.
	assert.equal(reply.usage.input, 12);
	assert.equal(reply.usage.output, 10);
	assert.equal(reply.usage.cacheRead, 5);
	assert.equal(reply.usage.cacheWrite, 0);
	assert.equal(reply.usage.reasoning, 6);
	assert.equal(reply.usage.totalTokens, 27);

	const expected_cost =
		(12 * 0.3) / 1e6 + (10 * 2.5) / 1e6 + (5 * 0.075) / 1e6;

	assert.ok(Math.abs(reply.usage.cost.total - expected_cost) < 1e-15);

	const kinds = events.map((event) => event.type);
	assert.deepEqual(kinds, [
		'text_start',
		'text_delta',
		'text_delta',
		'text_end',
	]);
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

void test('streams thinking with its signature and then text', async () => {
	const { reply, events } = await run(user_context(), [
		parts_chunk([
			{ text: 'think ', thought: true, thoughtSignature: 'AAAA' },
		]),
		parts_chunk([{ text: 'more', thought: true }]),
		parts_chunk([{ text: 'answer' }]),
		finish_chunk('STOP'),
	]);

	assert.equal(reply.content[0].type, 'thinking');
	assert.equal(
		reply.content[0].type === 'thinking'
			? reply.content[0].thinking
			: '',
		'think more',
	);
	assert.equal(
		reply.content[0].type === 'thinking'
			? reply.content[0].signature
			: undefined,
		'AAAA',
	);
	assert.equal(text_of(reply), 'answer');

	assert.deepEqual(
		events.map((event) => event.type),
		[
			'thinking_start',
			'thinking_delta',
			'thinking_delta',
			'thinking_end',
			'text_start',
			'text_delta',
			'text_end',
		],
	);
});

void test('streams a function call and maps a STOP to toolUse', async () => {
	const { reply, events } = await run(user_context(), [
		parts_chunk([
			{ functionCall: { name: 'lookup', args: { city: 'Oslo' } } },
		]),
		finish_chunk('STOP'),
	]);

	const call = reply.content[0];

	assert.equal(call.type, 'toolCall');
	assert.equal(call.type === 'toolCall' ? call.name : '', 'lookup');
	assert.deepEqual(call.type === 'toolCall' ? call.arguments : {}, {
		city: 'Oslo',
	});
	assert.match(
		call.type === 'toolCall' ? call.id : '',
		/^lookup_\d+_\d+$/,
	);
	assert.equal(reply.stopReason, 'toolUse');

	assert.deepEqual(
		events.map((event) => event.type),
		['toolcall_start', 'toolcall_delta', 'toolcall_end'],
	);
});

void test('keeps a provider function-call id and replaces a duplicate', async () => {
	const { reply } = await run(user_context(), [
		parts_chunk([
			{
				functionCall: {
					id: 'call_a',
					name: 'lookup',
					args: { city: 'Oslo' },
				},
			},
			{
				functionCall: {
					id: 'call_a',
					name: 'lookup',
					args: { city: 'Rome' },
				},
			},
		]),
		finish_chunk('STOP'),
	]);

	const [first, second] = reply.content;

	assert.equal(first.type === 'toolCall' ? first.id : '', 'call_a');
	assert.notEqual(
		second.type === 'toolCall' ? second.id : '',
		'call_a',
	);
	assert.match(
		second.type === 'toolCall' ? second.id : '',
		/^lookup_\d+_\d+$/,
	);
});

void test('rejects a stream without a finish reason', async () => {
	await assert.rejects(
		run(user_context(), [parts_chunk([{ text: 'cut' }])]),
		/Google stream ended without a finish reason after receiving 1 chunk/,
	);
});

void test('reports a blocked prompt', async () => {
	await assert.rejects(
		run(user_context(), [
			chunk({
				promptFeedback: {
					blockReason: 'SAFETY',
					safetyRatings: [
						{
							category: 'HARM_CATEGORY_HATE_SPEECH',
							probability: 'HIGH',
						},
					],
				},
			}),
		]),
		/Google prompt blocked: SAFETY\. Safety rating: HARM_CATEGORY_HATE_SPEECH \(HIGH\)/,
	);
});

void test('rejects a finish reason that is a refusal', async () => {
	await assert.rejects(
		run(user_context(), [finish_chunk('SAFETY')]),
		/Provider stopped with: SAFETY/,
	);
});

void test('reports a mid-stream error chunk with its message', async () => {
	await assert.rejects(
		run(user_context(), [
			parts_chunk([{ text: 'par' }]),
			chunk({
				error: {
					code: 429,
					message: 'quota exhausted',
					status: 'RESOURCE_EXHAUSTED',
				},
			}),
		]),
		/quota exhausted/,
	);
});

// ---------------------------------------------------------------------------
// Whole-stream behaviour
// ---------------------------------------------------------------------------

void test('an abort surfaces as an aborted reply through make_stream', async () => {
	const controller = new AbortController();
	controller.abort();
	const client = fake_client([finish_chunk('STOP')]);

	const stream = make_stream(
		vertex_base,
		(emit) =>
			google(
				vertex_base,
				user_context(),
				{
					apiKey: 'ya29.synthetic',
					fetch: client.fetch_function,
					signal: controller.signal,
					env: {
						GOOGLE_CLOUD_PROJECT: 'proj',
						GOOGLE_CLOUD_LOCATION: 'global',
					},
				},
				emit,
			),
		{ signal: controller.signal },
	);

	const reply = await stream.result();

	assert.equal(reply.stopReason, 'aborted');
});

void test('a provider refusal surfaces as an error reply through make_stream', async () => {
	const client = fake_client([
		finish_chunk('MALFORMED_FUNCTION_CALL'),
	]);

	const stream = make_stream(gemini_base, (emit) =>
		google(
			gemini_base,
			user_context(),
			{ apiKey: 'test-key', fetch: client.fetch_function },
			emit,
		),
	);

	const events: AssistantMessageEvent[] = [];

	for await (const event of stream) events.push(event);

	assert.equal(events[0].type, 'start');
	assert.equal(events.at(-1)?.type, 'error');
	assert.equal((await stream.result()).stopReason, 'error');
	assert.match(
		(await stream.result()).errorMessage ?? '',
		/Provider stopped with: MALFORMED_FUNCTION_CALL/,
	);
});
