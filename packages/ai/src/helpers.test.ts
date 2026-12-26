import assert from 'node:assert/strict';
import test from 'node:test';
import {
	clamp_thinking_level,
	content_text,
	get_supported_thinking_levels,
	is_context_overflow,
	is_recoverable_length,
	normalize_context,
	uuidv7,
	validate_tool_arguments,
} from './helpers.ts';
import type {
	AssistantMessage,
	JsonObject,
	Model,
	ModelThinkingLevel,
	Tool,
	ToolCall,
} from './types.ts';

const free_cost = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
};

function test_model(overrides: Partial<Model> = {}): Model {
	return {
		id: 'test-model',
		name: 'Test Model',
		api: 'scripted',
		provider: 'scripted',
		baseUrl: 'https://example.invalid',
		input: ['text'],
		cost: free_cost,
		reasoning: false,
		contextWindow: 1000,
		maxTokens: 100,
		...overrides,
	};
}

function test_reply(
	overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
	return {
		role: 'assistant',
		content: [],
		api: 'scripted',
		provider: 'scripted',
		model: 'test-model',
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

function test_tool(
	parameters: Tool['parameters'],
	name = 'checked_tool',
): Tool {
	return { name, description: 'a tool', parameters };
}

function test_call(
	tool: Tool,
	arguments_value: JsonObject,
): ToolCall {
	return {
		type: 'toolCall',
		id: 'call-1',
		name: tool.name,
		arguments: arguments_value,
	};
}

/** The error a call throws, so a test can read its message. */
function thrown(run: () => void): Error {
	try {
		run();
	} catch (error) {
		// SAFETY: the code under test only throws Error instances.
		return error as Error;
	}

	return assert.fail('expected the call to throw');
}

// ---------------------------------------------------------------------------
// Thinking levels
// ---------------------------------------------------------------------------

void test('a model without reasoning offers off alone', () => {
	assert.deepEqual(get_supported_thinking_levels(test_model()), [
		'off',
	]);
});

void test('extended levels need a mapping, so they are offered only when set', () => {
	const unmapped = test_model({ reasoning: true });

	assert.deepEqual(get_supported_thinking_levels(unmapped), [
		'off',
		'minimal',
		'low',
		'medium',
		'high',
	]);

	const mapped = test_model({
		reasoning: true,
		thinkingLevelMap: { xhigh: 'xhigh', max: 'max' },
	});

	assert.deepEqual(get_supported_thinking_levels(mapped), [
		'off',
		'minimal',
		'low',
		'medium',
		'high',
		'xhigh',
		'max',
	]);
});

void test('a level mapped to null is not offered', () => {
	const model = test_model({
		reasoning: true,
		thinkingLevelMap: { minimal: null, high: null },
	});

	assert.deepEqual(get_supported_thinking_levels(model), [
		'off',
		'low',
		'medium',
	]);
});

void test('clamp keeps a level the model offers', () => {
	const model = test_model({ reasoning: true });

	assert.equal(clamp_thinking_level(model, 'medium'), 'medium');
});

void test('clamp raises to the next stronger level before falling back', () => {
	const model = test_model({
		reasoning: true,
		thinkingLevelMap: { high: null, xhigh: 'xhigh' },
	});

	assert.equal(clamp_thinking_level(model, 'high'), 'xhigh');
});

void test('clamp falls back to the strongest offered level when none above is', () => {
	const model = test_model({
		reasoning: true,
		thinkingLevelMap: { high: null, xhigh: null, max: null },
	});

	assert.equal(clamp_thinking_level(model, 'max'), 'medium');
});

void test('clamp at off stays off, and an unknown level becomes off', () => {
	const model = test_model({ reasoning: true });

	assert.equal(clamp_thinking_level(model, 'off'), 'off');

	// SAFETY: a stored session can name a level this version dropped.
	const unknown_level = 'enormous' as ModelThinkingLevel;

	assert.equal(clamp_thinking_level(model, unknown_level), 'off');
});

// ---------------------------------------------------------------------------
// Message text
// ---------------------------------------------------------------------------

void test('content_text returns a string as it is', () => {
	assert.equal(content_text('plain prompt'), 'plain prompt');
});

void test('content_text joins text blocks and skips thinking, images and calls', () => {
	const text = content_text([
		{ type: 'text', text: 'first' },
		{ type: 'thinking', thinking: 'hidden' },
		{ type: 'image', data: 'AAAA', mimeType: 'image/png' },
		{
			type: 'toolCall',
			id: 'call-1',
			name: 'read',
			arguments: { path: 'a.ts' },
		},
		{ type: 'text', text: 'second' },
	]);

	assert.equal(text, 'first\nsecond');
});

void test('content_text uses the given separator and returns empty text for no text', () => {
	assert.equal(
		content_text(
			[
				{ type: 'text', text: 'a' },
				{ type: 'text', text: 'b' },
			],
			' ',
		),
		'a b',
	);

	assert.equal(
		content_text([{ type: 'thinking', thinking: 'hmm' }]),
		'',
	);
});

// ---------------------------------------------------------------------------
// Request normalization
// ---------------------------------------------------------------------------

void test('normalize_context folds the prompt and tools into one system message', () => {
	const tool = test_tool({ type: 'object', properties: {} });

	const messages = [
		{
			role: 'user' as const,
			content: [{ type: 'text' as const, text: 'hi' }],
			timestamp: 7,
		},
	];

	const { messages: normalized } = normalize_context({
		systemPrompt: 'be brief',
		tools: [tool],
		messages,
	});

	assert.equal(normalized.length, 2);
	assert.equal(normalized[0].role, 'system');
	assert.deepEqual(normalized[0], {
		role: 'system',
		content: 'be brief',
		timestamp: 0,
		toolsAdded: [tool],
	});
	assert.deepEqual(normalized[1], messages[0]);
});

void test('normalize_context carries tools without a prompt', () => {
	const tool = test_tool({ type: 'object', properties: {} });

	const { messages } = normalize_context({
		tools: [tool],
		messages: [],
	});

	assert.deepEqual(messages, [
		{ role: 'system', content: '', timestamp: 0, toolsAdded: [tool] },
	]);
});

void test('normalize_context leaves the caller list as it is otherwise', () => {
	const messages: AssistantMessage[] = [test_reply()];
	const { messages: normalized } = normalize_context({ messages });

	assert.equal(normalized, messages);
	assert.deepEqual(messages.length, 1);
});

void test('normalize_context never changes the messages it was given', () => {
	const messages = [
		{
			role: 'user' as const,
			content: [{ type: 'text' as const, text: 'hi' }],
			timestamp: 1,
		},
	];

	const before = structuredClone(messages);

	normalize_context({ systemPrompt: 'prompt', messages });

	assert.deepEqual(messages, before);
});

// ---------------------------------------------------------------------------
// Ordered ids
// ---------------------------------------------------------------------------

const uuid_pattern =
	/^([0-9a-f]{8})-([0-9a-f]{4})-7([0-9a-f]{3})-([89ab][0-9a-f]{3})-([0-9a-f]{12})$/;

void test('uuidv7 writes the timestamp and the version 7 layout', () => {
	const timestamp = 1_700_000_000_000;
	const id = uuidv7(timestamp);
	const match = uuid_pattern.exec(id);

	assert.ok(match, `not a version 7 uuid: ${id}`);
	assert.equal(Number.parseInt(match[1] + match[2], 16), timestamp);
});

void test('uuidv7 ids for one timestamp differ and sort in creation order', () => {
	const timestamp = 1_700_000_000_500;
	const first = uuidv7(timestamp);
	const second = uuidv7(timestamp);

	assert.notEqual(first, second);
	assert.ok(first < second, `${first} should sort before ${second}`);
});

void test('uuidv7 does not hand out an id that sorts before one from a later clock', () => {
	const real_now = Date.now;

	try {
		Date.now = () => 2_000;
		const later = uuidv7();

		Date.now = () => 1_000;
		const earlier = uuidv7();

		assert.ok(
			earlier > later,
			`${earlier} should sort after ${later}`,
		);
		assert.equal(
			Number.parseInt(earlier.replaceAll('-', '').slice(0, 12), 16),
			2_000,
		);
	} finally {
		Date.now = real_now;
	}
});

void test('uuidv7 rejects a timestamp that is not a whole millisecond in range', () => {
	assert.throws(() => uuidv7(1.5), RangeError);
	assert.throws(() => uuidv7(-1), RangeError);
	assert.throws(() => uuidv7(0x1_0000_0000_0000), RangeError);
	assert.throws(() => uuidv7(Number.NaN), RangeError);
});

// ---------------------------------------------------------------------------
// Overflow
// ---------------------------------------------------------------------------

const overflow_errors = [
	'prompt is too long: 213462 tokens > 200000 maximum',
	'{"error":{"type":"request_too_large","message":"Request exceeds the maximum size"}}',
	'Your input exceeds the context window of this model',
	"Requested token count exceeds the model's maximum context length of 131072 tokens",
	'litellm.ContextWindowExceededError: Context Window exceeded for given call.',
	'The input token count (1196265) exceeds the maximum number of tokens allowed (1048575)',
	"This model's maximum prompt length is 131072 but the request contains 537812 tokens",
	'Please reduce the length of the messages or completion',
	"This endpoint's maximum context length is 200000 tokens. However, you requested about 265330 tokens",
	'Input length 300000 exceeds the maximum allowed input length of 262144 tokens.',
	"The input (300000 tokens) is longer than the model's context length (262144 tokens).",
	'the request exceeds the available context size, try increasing it',
	'tokens to keep from the initial prompt is greater than the context length',
	'Your request exceeded model token limit: 200000 (requested: 250000)',
	'Prompt contains 300000 tokens, too large for model with 128000 maximum context length',
	'Prompt has 250000 tokens, but the configured context size is 131072 tokens',
	'prompt too long; exceeded max context length by 100 tokens',
	'Range of input length should be [1, 131072]',
	'model_context_window_exceeded',
	'413 {"error":{"type":"request_too_large"}}',
	'github-copilot API error (413): {"message":"failed to parse request"}',
];

void test('is_context_overflow recognises every provider overflow message', () => {
	for (const errorMessage of overflow_errors) {
		const reply = test_reply({ stopReason: 'error', errorMessage });

		assert.equal(is_context_overflow(reply), true, errorMessage);
	}
});

void test('is_context_overflow leaves throttling and rate limits alone', () => {
	const errors = [
		'Throttling error: Too many tokens, please wait before trying again.',
		'Rate limit reached: too many tokens for this minute',
		'429 Too many requests',
	];

	for (const errorMessage of errors) {
		const reply = test_reply({ stopReason: 'error', errorMessage });

		assert.equal(is_context_overflow(reply), false, errorMessage);
	}
});

void test('is_context_overflow needs an error stop to read the error text', () => {
	const reply = test_reply({
		stopReason: 'stop',
		errorMessage: 'prompt is too long: 10 tokens > 5 maximum',
	});

	assert.equal(is_context_overflow(reply), false);
});

void test('is_context_overflow reads a bodyless Cerebras status only for Cerebras', () => {
	const errorMessage = '400 (no body)';

	assert.equal(
		is_context_overflow(
			test_reply({
				provider: 'cerebras',
				stopReason: 'error',
				errorMessage,
			}),
		),
		true,
	);
	assert.equal(
		is_context_overflow(
			test_reply({ stopReason: 'error', errorMessage }),
		),
		false,
	);
});

void test('is_context_overflow detects a successful reply whose input filled the window', () => {
	const filled = test_reply({
		usage: {
			input: 900,
			cacheRead: 150,
			output: 20,
			cacheWrite: 0,
			totalTokens: 1070,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
	});

	assert.equal(is_context_overflow(filled, 1000), true);
	assert.equal(is_context_overflow(filled, 1050), false);
	assert.equal(is_context_overflow(filled), false);
});

void test('is_context_overflow detects a length stop with no output in a full window', () => {
	const full = test_reply({
		stopReason: 'length',
		usage: {
			input: 1000,
			cacheRead: 0,
			output: 0,
			cacheWrite: 0,
			totalTokens: 1000,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
	});

	assert.equal(is_context_overflow(full, 1000), true);
	assert.equal(is_context_overflow(full, 2000), false);

	const short = test_reply({
		...full,
		usage: { ...full.usage, input: 500, totalTokens: 500 },
	});

	assert.equal(is_context_overflow(short, 1000), false);
});

// ---------------------------------------------------------------------------
// Recoverable length limits
// ---------------------------------------------------------------------------

void test('is_recoverable_length reports a stop below the limit the caller wanted', () => {
	const reply = test_reply({
		stopReason: 'length',
		usage: {
			input: 10,
			cacheRead: 0,
			output: 40,
			cacheWrite: 0,
			totalTokens: 50,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
	});

	assert.equal(is_recoverable_length(reply, 100), true);
	assert.equal(is_recoverable_length(reply, 40), false);
	assert.equal(is_recoverable_length(reply, 0), false);
	assert.equal(
		is_recoverable_length({ ...reply, stopReason: 'stop' }, 100),
		false,
	);
});

// ---------------------------------------------------------------------------
// Tool argument validation
// ---------------------------------------------------------------------------

const count_tool = test_tool(
	{
		type: 'object',
		properties: { count: { type: 'integer' } },
		required: ['count'],
	},
	'set_count',
);

void test('validate_tool_arguments coerces a numeric string to a number', () => {
	assert.deepEqual(
		validate_tool_arguments(
			count_tool,
			test_call(count_tool, { count: '42' }),
		),
		{
			count: 42,
		},
	);
});

void test('validate_tool_arguments wraps one value declared as an array', () => {
	const tool = test_tool({
		type: 'object',
		properties: {
			names: { type: 'array', items: { type: 'string' } },
		},
		required: ['names'],
	});

	assert.deepEqual(
		validate_tool_arguments(tool, test_call(tool, { names: 'one' })),
		{
			names: ['one'],
		},
	);
});

void test('validate_tool_arguments drops null from an optional member that rules it out', () => {
	const tool = test_tool({
		type: 'object',
		properties: { path: { type: 'string' } },
	});

	assert.deepEqual(
		validate_tool_arguments(tool, test_call(tool, { path: null })),
		{},
	);
});

void test('validate_tool_arguments keeps null the schema allows', () => {
	const tool = test_tool({
		type: 'object',
		properties: { exit_code: { type: ['integer', 'null'] } },
		required: ['exit_code'],
	});

	assert.deepEqual(
		validate_tool_arguments(
			tool,
			test_call(tool, { exit_code: null }),
		),
		{ exit_code: null },
	);
});

void test('validate_tool_arguments names the tool, the failing path and the arguments', () => {
	const error = thrown(() =>
		validate_tool_arguments(count_tool, test_call(count_tool, {})),
	);

	assert.match(
		error.message,
		/Validation failed for tool "set_count":/,
	);
	assert.match(error.message, /must have required property 'count'/);
	assert.match(error.message, /Received arguments:\n\{\}/);
});

void test('validate_tool_arguments reports nested paths as dotted paths', () => {
	const tool = test_tool({
		type: 'object',
		properties: {
			edits: {
				type: 'array',
				items: {
					type: 'object',
					properties: { oldText: { type: 'string' } },
					required: ['oldText'],
				},
			},
		},
		required: ['edits'],
	});

	const wrong_type = thrown(() =>
		validate_tool_arguments(
			tool,
			test_call(tool, { edits: [{ oldText: {} }] }),
		),
	);

	// A missing required member is a failure of the object that should hold it.
	const missing = thrown(() =>
		validate_tool_arguments(tool, test_call(tool, { edits: [{}] })),
	);

	assert.match(
		wrong_type.message,
		/edits\.0\.oldText: must be string/,
	);
	assert.match(
		missing.message,
		/edits\.0\.oldText: must have required property 'oldText'/,
	);
});

void test('validate_tool_arguments returns a copy and leaves the call unchanged', () => {
	const arguments_value = { count: '42' };
	const call = test_call(count_tool, arguments_value);
	const checked = validate_tool_arguments(count_tool, call);

	assert.notEqual(checked, arguments_value);
	assert.deepEqual(arguments_value, { count: '42' });
	assert.deepEqual(call.arguments, { count: '42' });
});

void test('validate_tool_arguments reports broken argument text first', () => {
	const call = {
		...test_call(count_tool, {}),
		argumentsError: 'the text was not JSON',
	};

	const error = thrown(() =>
		validate_tool_arguments(count_tool, call),
	);

	assert.equal(
		error.message,
		'Invalid arguments for tool "set_count": the text was not JSON',
	);
});

void test('validate_tool_arguments rejects only the value at a dangling reference', () => {
	const tool = test_tool({
		type: 'object',
		properties: {
			ok: { type: 'string' },
			broken: { $ref: '#/$defs/missing' },
		},
		required: ['ok'],
	});

	assert.deepEqual(
		validate_tool_arguments(tool, test_call(tool, { ok: 'fine' })),
		{
			ok: 'fine',
		},
	);

	assert.throws(
		() =>
			validate_tool_arguments(
				tool,
				test_call(tool, { ok: 'fine', broken: 'x' }),
			),
		/Validation failed for tool "checked_tool":\n {2}- broken:/,
	);
});

void test('validate_tool_arguments checks formats', () => {
	const tool = test_tool({
		type: 'object',
		properties: { link: { type: 'string', format: 'uri' } },
		required: ['link'],
	});

	assert.deepEqual(
		validate_tool_arguments(
			tool,
			test_call(tool, { link: 'https://example.com/a' }),
		),
		{ link: 'https://example.com/a' },
	);

	assert.throws(() =>
		validate_tool_arguments(
			tool,
			test_call(tool, { link: 'not a uri' }),
		),
	);
});

void test('validate_tool_arguments accepts a schema that declares another dialect', () => {
	const tool = test_tool({
		$schema: 'https://json-schema.org/draft/2020-12/schema',
		type: 'object',
		properties: { count: { type: 'integer' } },
		required: ['count'],
	});

	assert.deepEqual(
		validate_tool_arguments(tool, test_call(tool, { count: 3 })),
		{
			count: 3,
		},
	);
});
