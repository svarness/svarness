import assert from 'node:assert/strict';
import test from 'node:test';
import { catalog } from './catalog.ts';
import { classifier_apis, classify } from './classifier.ts';
import type {
	ClassifierAnswer,
	ClassifierContext,
	ClassifierModel,
	ClassifierResult,
	FetchFunction,
	ImageContent,
	JsonValue,
	SimpleStreamOptions,
} from './types.ts';
import {
	is_object,
	is_string,
	type WireObject,
} from './wire-values.ts';

interface Captured {
	url: string;
	headers: Headers;
	body: WireObject;
}

const PNG: ImageContent = {
	type: 'image',
	data: 'iVBORw0KGgo=',
	mimeType: 'image/png',
};

const WEBP: ImageContent = {
	type: 'image',
	data: 'UklGRg==',
	mimeType: 'image/webp',
};

function classifier_model(
	overrides: Partial<ClassifierModel> = {},
): ClassifierModel {
	return {
		type: 'classifier',
		id: 'jev-latest',
		name: 'Jev',
		api: 'typesafe-system-one',
		provider: 'typesafe',
		baseUrl: 'https://classify.example.invalid/v1/',
		input: ['text', 'image'],
		cost: { input: 1, output: 0, cacheRead: 0.5, cacheWrite: 2 },
		contextWindow: 100_000,
		...overrides,
	};
}

function classifier_context(
	overrides: Partial<ClassifierContext> = {},
): ClassifierContext {
	return {
		state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
		questions: {
			intent: {
				type: 'choice',
				instructions: 'Pick the intent',
				criteria: { allow: 'safe to run', deny: 'destructive' },
			},
			risk: {
				type: 'score',
				instructions: 'Rate the risk',
				criteria: ['none', 'low', 'high'],
			},
			blocked: {
				type: 'bool',
				instructions: 'Should this be blocked',
				criteria: { true: 'destructive', false: 'safe' },
			},
		},
		...overrides,
	};
}

/** Answers for `classifier_context()` in each family's wire form. */
const system_one_answers = {
	intent: {
		type: 'choice',
		choice: 'deny',
		probabilities: { allow: 0.1, deny: 0.9 },
		confidence: 0.9,
	},
	risk: { type: 'score', score: 2, confidence: 0.8 },
	blocked: { type: 'noul', noul: 0.95 },
};

const decision_answers = [
	{
		name: 'intent',
		type: 'choice',
		choice: 'deny',
		probabilities: [
			{ value: 'allow', probability: 0.1 },
			{ value: 'deny', probability: 0.9 },
		],
		confidence: 0.9,
	},
	{ name: 'risk', type: 'score', score: 2, confidence: 0.8 },
	{ name: 'blocked', type: 'predicate', probability: 0.95 },
];

const canonical_answers = {
	intent: {
		type: 'choice',
		choice: 'deny',
		probabilities: { allow: 0.1, deny: 0.9 },
		confidence: 0.9,
	},
	risk: { type: 'score', score: 2, confidence: 0.8 },
	blocked: { type: 'bool', probability: 0.95 },
};

const expected_answers = {
	intent: {
		type: 'choice',
		choice: 'deny',
		probabilities: { allow: 0.1, deny: 0.9 },
		confidence: 0.9,
	},
	risk: { type: 'score', score: 2, confidence: 0.8 },
	blocked: { type: 'bool', probability: 0.95 },
} satisfies Record<string, ClassifierAnswer>;

/** The URL a fetch call targets, whichever of its three forms named it. */
function request_url(input: string | URL | Request): string {
	if (input instanceof URL) return input.href;

	if (input instanceof Request) return input.url;

	return input;
}

/** The text body a fetch call carries; the classifier only posts JSON. */
function body_text(raw: BodyInit | null | undefined): string {
	if (is_string(raw)) return raw;

	throw new Error('expected a JSON text body');
}

/** The JSON object a fetch call carried, decoded from the text it sent. */
function body_object(raw: BodyInit | null | undefined): WireObject {
	const parsed: unknown = JSON.parse(body_text(raw));

	assert.ok(
		is_object(parsed),
		'expected the request body to be an object',
	);

	return parsed;
}

/** A fetch that answers with `body` as JSON and records the request. */
function json_fetch<T>(
	body: T,
	captured: Captured[] = [],
	status = 200,
): FetchFunction {
	const fetch_function: FetchFunction = async (input, init) => {
		captured.push({
			url: request_url(input),
			headers: new Headers(init?.headers),
			body: body_object(init?.body),
		});

		return new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' },
		});
	};

	return fetch_function;
}

interface Run {
	result: ClassifierResult;
	captured: Captured[];
}

async function run<T>(
	body: T,
	options: {
		model?: ClassifierModel;
		context?: ClassifierContext;
		simple?: SimpleStreamOptions;
		status?: number;
	} = {},
): Promise<Run> {
	const captured: Captured[] = [];

	const result = await classify(
		options.model ?? classifier_model(),
		options.context ?? classifier_context(),
		{
			apiKey: 'test-key',
			maxRetries: 0,
			fetch: json_fetch(body, captured, options.status),
			...options.simple,
		},
	);

	return { result, captured };
}

function failure(result: ClassifierResult, message: string): void {
	assert.equal(result.stopReason, 'error');
	assert.deepEqual(result.answers, {});
	assert.ok(
		result.errorMessage?.includes(message),
		`expected ${JSON.stringify(result.errorMessage)} to include ${message}`,
	);
}

void test('System One posts the state and every question to <baseUrl>/systemone', async () => {
	const { result, captured } = await run({
		answers: system_one_answers,
	});

	assert.equal(result.stopReason, 'stop');
	assert.equal(captured.length, 1);
	assert.equal(
		captured[0]?.url,
		'https://classify.example.invalid/v1/systemone',
	);
	assert.equal(
		captured[0]?.headers.get('authorization'),
		'Bearer test-key',
	);
	assert.equal(
		captured[0]?.headers.get('content-type'),
		'application/json',
	);
	assert.equal(
		captured[0]?.headers.get('TypeSafe-Danger-Zone-Images'),
		null,
	);
	assert.deepEqual(captured[0]?.body, {
		model: 'jev-latest',
		state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
		questions: {
			intent: {
				type: 'choice',
				instructions: 'Pick the intent',
				criteria: { allow: 'safe to run', deny: 'destructive' },
			},
			risk: {
				type: 'score',
				instructions: 'Rate the risk',
				criteria: ['none', 'low', 'high'],
			},
			blocked: {
				type: 'noul',
				instructions: 'Should this be blocked',
				criteria: { true: 'destructive', false: 'safe' },
			},
		},
	});
});

void test('System One maps noul answers to bool and prices the reported usage', async () => {
	const { result } = await run({
		id: 'gen-1',
		answers: system_one_answers,
		usage: {
			input_tokens: 1000,
			output_tokens: 0,
			input_tokens_details: {
				cached_tokens: 400,
				cache_write_tokens: 100,
			},
		},
	});

	assert.equal(result.responseId, 'gen-1');
	assert.deepEqual(result.answers, expected_answers);

	const usage = result.usage;

	assert.equal(usage?.input, 500);
	assert.equal(usage?.cacheRead, 400);
	assert.equal(usage?.cacheWrite, 100);
	assert.equal(usage?.totalTokens, 1000);
	assert.ok(Math.abs((usage?.cost.total ?? 0) - 0.0009) < 1e-12);
});

void test('a malformed answer keeps the billed usage and fails the request', async () => {
	const { result } = await run({
		answers: { intent: { type: 'choice' }, risk: {}, blocked: {} },
		usage: { input_tokens: 1000 },
	});

	failure(result, 'did not return a choice answer for intent');
	assert.equal(result.usage?.input, 1000);
});

void test('TypeSafe sends images as assets behind the opt-in header', async () => {
	const { result, captured } = await run(
		{ answers: system_one_answers },
		{ context: classifier_context({ images: [PNG] }) },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(
		captured[0]?.headers.get('TypeSafe-Danger-Zone-Images'),
		'true',
	);
	assert.deepEqual(captured[0]?.body.assets, {
		'<image-1>': {
			type: 'image',
			format: 'png',
			data_base64: PNG.data,
		},
	});
	assert.deepEqual(captured[0]?.body.state, [
		'<image-1>',
		{ command: 'rm -rf /tmp/x', cwd: '/tmp' },
	]);
});

void test('TypeSafe rejects an image format it cannot carry without a request', async () => {
	const { result, captured } = await run(
		{ answers: system_one_answers },
		{ context: classifier_context({ images: [WEBP] }) },
	);

	failure(result, 'accepts PNG and JPEG images for jev-latest');
	assert.equal(captured.length, 0);
});

async function state_image_request(model: ClassifierModel) {
	const { result, captured } = await run(
		{ answers: system_one_answers },
		{ model, context: classifier_context({ images: [PNG] }) },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(
		captured[0]?.headers.get('TypeSafe-Danger-Zone-Images'),
		null,
	);

	return captured[0]?.body;
}

void test('an OpenRouter-hosted System One model takes images as state parts', async () => {
	const model = classifier_model({
		id: '~liquid/d1-latest',
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
	});

	const body = await state_image_request(model);

	assert.deepEqual(body?.state, [
		{
			type: 'image_url',
			image_url: { url: `data:image/png;base64,${PNG.data}` },
		},
		{ command: 'rm -rf /tmp/x', cwd: '/tmp' },
	]);
	assert.equal(body?.assets, undefined);
});

void test('compat.imageInput wins over what the provider and host suggest', async () => {
	const model = classifier_model({
		id: 'decision-models/baseten-bison-latest',
		provider: 'baseten',
		baseUrl: 'https://inference.baseten.co/v1',
		compat: {
			imageInput: 'state-image-urls',
			sendImageOptInHeader: false,
		},
	});

	const body = await state_image_request(model);

	assert.ok(Array.isArray(body?.state));
});

void test('OpenRouter reported cost replaces the catalog estimate', async () => {
	const model = classifier_model({
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
	});

	const { result } = await run(
		{
			answers: system_one_answers,
			usage: {
				input_tokens: 1000,
				output_tokens: 0,
				cost: 0.0123,
				is_byok: false,
			},
		},
		{ model },
	);

	assert.equal(result.usage?.cost.total, 0.0123);
	assert.equal(result.usage?.cost.totalFromProvider, true);
});

void test('OpenRouter adds the upstream cost for a bring-your-own-key request', async () => {
	const model = classifier_model({
		provider: 'openrouter',
		baseUrl: 'https://openrouter.ai/api/v1',
	});

	const { result } = await run(
		{
			answers: system_one_answers,
			usage: {
				input_tokens: 1000,
				cost: 0.01,
				is_byok: true,
				cost_details: {
					upstream_inference_cost: null,
					upstream_inference_prompt_cost: 0.02,
					upstream_inference_completions_cost: 0.03,
				},
			},
		},
		{ model },
	);

	assert.ok(
		Math.abs((result.usage?.cost.total ?? 0) - 0.06) < 1e-12,
		`expected ${result.usage?.cost.total} to be the gateway plus upstream cost`,
	);
});

void test('a text-only classifier model refuses images before the request', async () => {
	const { result, captured } = await run(
		{ answers: system_one_answers },
		{
			model: classifier_model({ input: ['text'] }),
			context: classifier_context({ images: [PNG] }),
		},
	);

	failure(result, 'does not support image input for jev-latest');
	assert.equal(captured.length, 0);
});

void test('Workers AI fills its account placeholder from the provider env', async () => {
	const model = classifier_model({
		id: 'typesafe/jev',
		api: 'cloudflare-workers-ai-system-one',
		provider: 'cloudflare-workers-ai',
		baseUrl:
			'https://api.cloudflare.com/client/v4/accounts/{CLOUDFLARE_ACCOUNT_ID}/ai',
	});

	const { result, captured } = await run(
		{
			success: true,
			result: { model: 'typesafe/jev', answers: system_one_answers },
		},
		{ model, simple: { env: { CLOUDFLARE_ACCOUNT_ID: 'acct-1' } } },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(
		captured[0]?.url,
		'https://api.cloudflare.com/client/v4/accounts/acct-1/ai/run',
	);
	assert.deepEqual(captured[0]?.body.input, {
		state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
		questions: system_one_answers_to_questions(),
	});
});

/** The questions `classifier_context()` sends, in System One wire form. */
function system_one_answers_to_questions() {
	return {
		intent: {
			type: 'choice',
			instructions: 'Pick the intent',
			criteria: { allow: 'safe to run', deny: 'destructive' },
		},
		risk: {
			type: 'score',
			instructions: 'Rate the risk',
			criteria: ['none', 'low', 'high'],
		},
		blocked: {
			type: 'noul',
			instructions: 'Should this be blocked',
			criteria: { true: 'destructive', false: 'safe' },
		},
	};
}

void test('Workers AI reads answers inside a completed run record', async () => {
	const model = classifier_model({
		api: 'cloudflare-workers-ai-system-one',
		provider: 'cloudflare-workers-ai',
		baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct/ai',
	});

	const { result } = await run(
		{
			success: true,
			result: {
				state: 'Completed',
				result: {
					answers: system_one_answers,
					usage: { input_tokens: 40, output_tokens: 0 },
				},
			},
		},
		{ model },
	);

	assert.equal(result.stopReason, 'stop');
	assert.deepEqual(result.answers, expected_answers);
	assert.equal(result.usage?.totalTokens, 40);
});

void test('Workers AI reports an unfinished run and its own errors', async () => {
	const model = classifier_model({
		api: 'cloudflare-workers-ai-system-one',
		provider: 'cloudflare-workers-ai',
		baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct/ai',
	});

	const pending = await run(
		{ success: true, result: { state: 'Running' } },
		{ model },
	);

	failure(pending.result, 'run did not complete (state: Running)');

	const refused = await run(
		{
			success: false,
			errors: [{ message: 'bad input' }, { message: 'try again' }],
		},
		{ model },
	);

	failure(
		refused.result,
		'Cloudflare Workers AI error: bad input; try again',
	);
});

void test('Workers AI sends Clef images as data URLs and caps them at four', async () => {
	const model = classifier_model({
		id: '@cf/cloudflare/clef',
		api: 'cloudflare-workers-ai-system-one',
		provider: 'cloudflare-workers-ai',
		baseUrl: 'https://api.cloudflare.com/client/v4/accounts/acct/ai',
	});

	const { result, captured } = await run(
		{ success: true, result: { answers: system_one_answers } },
		{ model, context: classifier_context({ images: [PNG, WEBP] }) },
	);

	assert.equal(result.stopReason, 'stop');
	assert.deepEqual(captured[0]?.body.input, {
		state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
		images: [
			`data:image/png;base64,${PNG.data}`,
			`data:image/webp;base64,${WEBP.data}`,
		],
		questions: system_one_answers_to_questions(),
	});

	const crowded = await run(
		{ success: true, result: { answers: system_one_answers } },
		{
			model,
			context: classifier_context({
				images: [PNG, PNG, PNG, PNG, PNG],
			}),
		},
	);

	failure(
		crowded.result,
		'accepts at most 4 images for @cf/cloudflare/clef',
	);
});

void test('Decisions posts JSON text and maps questions to its own types', async () => {
	const model = classifier_model({
		id: 'gpt-6-luna',
		api: 'openai-decisions',
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
	});

	const { result, captured } = await run(
		{ answers: decision_answers },
		{ model },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(
		captured[0]?.url,
		'https://api.openai.com/v1/decisions',
	);
	assert.deepEqual(captured[0]?.body, {
		model: 'gpt-6-luna',
		input: JSON.stringify({ command: 'rm -rf /tmp/x', cwd: '/tmp' }),
		questions: [
			{
				type: 'choice',
				name: 'intent',
				instructions: 'Pick the intent',
				choices: [
					{ value: 'allow', description: 'safe to run' },
					{ value: 'deny', description: 'destructive' },
				],
			},
			{
				type: 'score',
				name: 'risk',
				instructions: 'Rate the risk',
				levels: [
					{ label: 'none' },
					{ label: 'low' },
					{ label: 'high' },
				],
			},
			{
				type: 'predicate',
				name: 'blocked',
				instructions:
					'Should this be blocked\n\nTrue means: destructive\nFalse means: safe',
			},
		],
	});
});

void test('Decisions reads named answers and prices its usage', async () => {
	const model = classifier_model({
		api: 'openai-decisions',
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
	});

	const { result } = await run(
		{
			answers: decision_answers,
			usage: { input_tokens: 200, output_tokens: 20 },
		},
		{ model },
	);

	assert.deepEqual(result.answers, expected_answers);
	assert.equal(result.usage?.totalTokens, 220);
});

void test('Decisions reports a refusal and rejects an unknown answer name', async () => {
	const model = classifier_model({
		api: 'openai-decisions',
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
	});

	const refused = await run(
		{
			answers: [
				{ name: 'intent', type: 'refusal' },
				...decision_answers.slice(1),
			],
		},
		{ model },
	);

	failure(refused.result, 'refused to answer intent');

	const missing = await run(
		{ answers: decision_answers.slice(1) },
		{ model },
	);

	failure(missing.result, 'did not return an answer for intent');
});

void test('Decisions sends images as one user message and caps them at 128', async () => {
	const model = classifier_model({
		api: 'openai-decisions',
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
	});

	const { result, captured } = await run(
		{ answers: decision_answers },
		{ model, context: classifier_context({ images: [PNG] }) },
	);

	assert.equal(result.stopReason, 'stop');
	assert.deepEqual(captured[0]?.body.input, [
		{
			role: 'user',
			content: [
				{
					type: 'input_text',
					text: JSON.stringify({
						command: 'rm -rf /tmp/x',
						cwd: '/tmp',
					}),
				},
				{
					type: 'input_image',
					image_url: `data:image/png;base64,${PNG.data}`,
				},
			],
		},
	]);

	const crowded = await run(
		{ answers: decision_answers },
		{
			model,
			context: classifier_context({
				images: Array.from({ length: 129 }, () => PNG),
			}),
		},
	);

	failure(crowded.result, 'accepts at most 128 images, got 129');
});

void test('Decisions explains a gateway timeout', async () => {
	const model = classifier_model({
		api: 'openai-decisions',
		provider: 'openai',
		baseUrl: 'https://api.openai.com/v1',
	});

	const { result } = await run(
		{ error: { message: 'gateway' } },
		{ model, status: 504 },
	);

	failure(
		result,
		'error (504): the request timed out at the gateway',
	);
});

void test('the decision protocol sends its own context and session id', async () => {
	const model = classifier_model({
		id: 'clef',
		api: 'pi-decision',
		provider: 'radius',
		baseUrl: 'https://radius.example.invalid/v1',
	});

	const { result, captured } = await run(
		{
			answers: canonical_answers,
			responseId: 'dec-1',
			usage: {
				input: 300,
				output: 0,
				cacheRead: 100,
				totalTokens: 400,
				cost: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					total: 0.25,
				},
			},
		},
		{ model, simple: { sessionId: 'session-1' } },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(result.responseId, 'dec-1');
	assert.deepEqual(captured[0]?.body, {
		model: 'clef',
		context: {
			state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
			questions: classifier_context().questions,
		},
		options: { sessionId: 'session-1' },
	});
	assert.deepEqual(result.answers, expected_answers);
	assert.equal(result.usage?.totalTokens, 400);
	assert.equal(result.usage?.cost.total, 0.25);
	assert.equal(result.usage?.cost.totalFromProvider, undefined);
});

void test('the decision protocol carries images as given', async () => {
	const model = classifier_model({
		api: 'pi-decision',
		provider: 'radius',
		baseUrl: 'https://radius.example.invalid/v1',
	});

	const { result, captured } = await run(
		{ answers: canonical_answers },
		{ model, context: classifier_context({ images: [PNG] }) },
	);

	assert.equal(result.stopReason, 'stop');
	assert.deepEqual(captured[0]?.body.context, {
		state: { command: 'rm -rf /tmp/x', cwd: '/tmp' },
		images: [PNG],
		questions: classifier_context().questions,
	});

	const text_only = await run(
		{ answers: canonical_answers },
		{
			model: classifier_model({
				id: 'clef',
				api: 'pi-decision',
				provider: 'radius',
				baseUrl: 'https://radius.example.invalid/v1',
				input: ['text'],
			}),
			context: classifier_context({ images: [PNG] }),
		},
	);

	failure(text_only.result, 'does not support image input');
});

void test('the decision protocol checks every answer it prices', async () => {
	const model = classifier_model({
		api: 'pi-decision',
		provider: 'radius',
		baseUrl: 'https://radius.example.invalid/v1',
	});

	const unknown_choice = await run(
		{
			answers: {
				...canonical_answers,
				intent: {
					type: 'choice',
					choice: 'maybe',
					probabilities: { allow: 0.1, deny: 0.9 },
					confidence: 0.9,
				},
			},
		},
		{ model },
	);

	failure(
		unknown_choice.result,
		'returned unknown choice "maybe" for intent',
	);

	const unknown_probability = await run(
		{
			answers: {
				...canonical_answers,
				intent: {
					type: 'choice',
					choice: 'deny',
					probabilities: { maybe: 0.9 },
					confidence: 0.9,
				},
			},
		},
		{ model },
	);

	failure(
		unknown_probability.result,
		'unknown choice "maybe" in probabilities',
	);

	const out_of_range = await run(
		{
			answers: {
				...canonical_answers,
				risk: { type: 'score', score: 3, confidence: 0.8 },
			},
		},
		{ model },
	);

	failure(out_of_range.result, 'out-of-range score for risk: 3');

	const low_probability = await run(
		{
			answers: {
				...canonical_answers,
				blocked: { type: 'bool', probability: 1.5 },
			},
		},
		{ model },
	);

	failure(
		low_probability.result,
		'out-of-range probability for blocked: 1.5',
	);
});

void test('an unclaimed classifier api fails without a request', async () => {
	const { result, captured } = await run(
		{},
		{
			model: classifier_model({
				api: 'probe-classifier',
				provider: 'probe',
			}),
		},
	);

	failure(result, 'Unsupported classifier API: probe-classifier');
	assert.equal(captured.length, 0);
});

void test('a missing credential fails before any request', async () => {
	const captured: Captured[] = [];

	const result = await classify(
		classifier_model(),
		classifier_context(),
		{
			maxRetries: 0,
			fetch: json_fetch({ answers: system_one_answers }, captured),
		},
	);

	failure(result, 'No API key for provider: typesafe');
	assert.equal(captured.length, 0);
});

void test('an aborted request reports aborted, not an error', async () => {
	const controller = new AbortController();

	controller.abort();

	const result = await classify(
		classifier_model(),
		classifier_context(),
		{
			apiKey: 'test-key',
			maxRetries: 0,
			signal: controller.signal,
			fetch: json_fetch({ answers: system_one_answers }),
		},
	);

	assert.equal(result.stopReason, 'aborted');
	assert.deepEqual(result.answers, {});
});

void test('a provider error keeps its status and detail and drops the answers', async () => {
	const { result } = await run(
		{ error: { message: 'model not found' } },
		{ status: 404 },
	);

	failure(result, 'System One API error (404): model not found');
});

void test('a non-JSON reply fails as an unexpected response', async () => {
	const fetch_function: FetchFunction = async () =>
		new Response('<html>nope</html>', {
			status: 200,
			headers: { 'content-type': 'text/html' },
		});

	const result = await classify(
		classifier_model(),
		classifier_context(),
		{
			apiKey: 'test-key',
			maxRetries: 0,
			fetch: fetch_function,
		},
	);

	failure(result, 'System One API returned an unexpected response');
});

void test('every classifier api in the catalog has a family that answers', async () => {
	const replies = new Map<string, JsonValue>([
		[
			'typesafe-system-one',
			{ answers: { blocked: { type: 'noul', noul: 0.5 } } },
		],
		[
			'cloudflare-workers-ai-system-one',
			{
				success: true,
				result: { answers: { blocked: { type: 'noul', noul: 0.5 } } },
			},
		],
		[
			'openai-decisions',
			{
				answers: [
					{ name: 'blocked', type: 'predicate', probability: 0.5 },
				],
			},
		],
		[
			'pi-decision',
			{ answers: { blocked: { type: 'bool', probability: 0.5 } } },
		],
	]);

	const models = catalog().flatMap((entry) => entry.classifiers);
	const apis = new Set(models.map((model) => model.api));

	assert.deepEqual([...apis].sort(), [...classifier_apis].sort());

	const context: ClassifierContext = {
		state: { command: 'echo hi' },
		questions: {
			blocked: {
				type: 'bool',
				instructions: 'Should this be blocked',
				criteria: { true: 'destructive', false: 'safe' },
			},
		},
	};

	for (const model of models) {
		const result = await classify(model, context, {
			apiKey: 'test-key',
			maxRetries: 0,
			fetch: json_fetch(replies.get(model.api)),
		});

		assert.equal(
			result.stopReason,
			'stop',
			`${model.provider}/${model.id} (${model.api}): ${result.errorMessage}`,
		);
		assert.deepEqual(result.answers, {
			blocked: { type: 'bool', probability: 0.5 },
		});
	}
});
