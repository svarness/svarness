import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import {
	fake_client,
	type CapturedRequest,
} from './adapter-fixtures.ts';
import {
	with_server,
	type CapturedRequest as BedrockRequest,
} from './bedrock-fixtures.ts';
import {
	bedrock_frames,
	fixture_text,
	fixture_usage,
	protocols,
	reported_cost,
} from './compatibility-fixtures.ts';
import { get_supported_thinking_levels } from './helpers.ts';
import { builtin_models } from './runtime.ts';
import {
	scripted_assistant_message,
	scripted_text,
	scripted_tool_call,
} from './testing.ts';
import type { Context, JsonObject, Model } from './types.ts';
import { is_number, is_object } from './wire-values.ts';

// This test runs in its own Node test process. Never invoke a developer's
// configured AWS profile or allow an ambient token to override the fixture.
for (const name of Object.keys(process.env))
	if (name.startsWith('AWS_')) delete process.env[name];

process.env.AWS_EC2_METADATA_DISABLED = 'true';

const api_key = 'sk-fixture-key';

const codex_token =
	'test.' +
	Buffer.from(
		JSON.stringify({
			'https://api.openai.com/auth': {
				chatgpt_account_id: 'fixture',
			},
		}),
	).toString('base64url') +
	'.fixture';

const budget_tokens = 1234;

const offline_env = {
	AWS_REGION: 'us-east-1',
	AWS_ACCESS_KEY_ID: 'AKIDFIXTURE',
	AWS_SECRET_ACCESS_KEY: 'fixture-secret',
	AZURE_OPENAI_RESOURCE_NAME: 'fixture-resource',
	CLOUDFLARE_ACCOUNT_ID: 'fixture-account',
	CLOUDFLARE_GATEWAY_ID: 'fixture-gateway',
	GOOGLE_CLOUD_PROJECT: 'fixture-project',
	GOOGLE_CLOUD_LOCATION: 'us-central1',
};

const tool_call_id = 'call_lookup';

const context: Context = {
	systemPrompt: 'you are a lab assistant',
	messages: [
		{ role: 'user', content: 'lab question', timestamp: 1 },
		scripted_assistant_message(
			scripted_tool_call(
				'lookup',
				{ city: 'Oslo' },
				{ id: tool_call_id },
			),
			{ stopReason: 'toolUse', timestamp: 2 },
		),
		{
			role: 'toolResult',
			toolCallId: tool_call_id,
			toolName: 'lookup',
			content: [scripted_text('Oslo is the capital')],
			isError: false,
			timestamp: 3,
		},
	],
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
};

const replayed = [
	'you are a lab assistant',
	'lab question',
	'lookup',
	'Look up a city',
	'Oslo is the capital',
];

const runtime = builtin_models({ env: () => undefined });

function field(body: JsonObject, paths: string[]) {
	for (const path of paths) {
		const [key, child] = path.split('.');
		const parent = body[key];

		if (!child && parent !== undefined) return parent;

		if (child && is_object(parent) && child in parent)
			return parent[child];
	}
}

function check_request(
	model: Model,
	request: CapturedRequest,
	key: string,
	thinking: boolean,
) {
	const { url, headers, body } = request;
	const fixture = protocols.get(model.api)!;
	const target = new URL(url);
	assert.doesNotMatch(url, /[{}]|%7[bd]/i);
	assert.match(target.pathname + target.search, fixture.path);

	if (model.baseUrl && !model.baseUrl.includes('{'))
		assert.equal(target.host, new URL(model.baseUrl).host);

	const authenticated = fixture.headers.some((name) => {
		const value = headers.get(name);

		if (!fixture.frames)
			return value?.startsWith(
				'AWS4-HMAC-SHA256 Credential=' +
					offline_env.AWS_ACCESS_KEY_ID +
					'/',
			);

		return (
			value ===
			(name.endsWith('authorization') ? 'Bearer ' + key : key)
		);
	});

	assert.ok(
		authenticated,
		'Expected the synthetic credential in the protocol auth header',
	);
	const json = JSON.stringify(body);

	for (const fragment of replayed)
		assert.ok(json.includes(fragment), 'Missing ' + fragment);
	const tokens = field(body, fixture.budget);
	assert.ok(is_number(tokens) && tokens > 0, 'Missing output budget');

	if (!thinking && model.contextWindow >= 32768)
		assert.equal(tokens, budget_tokens);

	return field(body, fixture.thinking);
}

interface Loopback {
	url: string;
	requests: BedrockRequest[];
}

async function exchange(
	model: Model,
	thinking: boolean,
	server?: Loopback,
) {
	const fixture = protocols.get(model.api)!;
	const client = fake_client([fixture.frames ?? '']);

	const key =
		model.api === 'openai-codex-responses' ? codex_token : api_key;

	const level = get_supported_thinking_levels(model).at(-1);

	const stream = runtime.stream_simple(model, context, {
		env: offline_env,
		maxRetries: 0,
		maxTokens: budget_tokens,
		reasoning: thinking && level !== 'off' ? level : undefined,
		...(!server && { apiKey: key, fetch: client.fetch_function }),
	});

	let text = '';

	for await (const event of stream)
		if (event.type === 'text_delta') text += event.delta;
	const reply = await stream.result();
	assert.equal(reply.stopReason, 'stop');
	assert.equal(text, fixture_text);
	assert.deepEqual(
		reply.content
			.flatMap((part) => (part.type === 'text' ? [part.text] : []))
			.join(''),
		fixture_text,
	);
	const { input, output, totalTokens: total, cost } = reply.usage;
	assert.deepEqual({ input, output, total }, fixture_usage);

	const expected =
		model.api === 'pi-messages'
			? reported_cost.total
			: (input * model.cost.input + output * model.cost.output) / 1e6;

	assert.ok(
		Math.abs(cost.total - expected) < 1e-10,
		'Incorrect reported price',
	);

	if (!server) {
		assert.equal(client.requests.length, 1);

		return check_request(model, client.requests[0], key, thinking);
	}

	assert.equal(server.requests.length, 1);
	const request = server.requests.shift()!;

	const headers = new Headers({
		authorization: String(request.headers.authorization),
	});

	return check_request(
		model,
		{ url: server.url + request.path, headers, body: request.body },
		key,
		thinking,
	);
}

for (const [api, models] of Map.groupBy(
	runtime.get_models(),
	(model) => model.api,
)) {
	void test(
		api + ': verify every catalog entry against its wire protocol',
		async (t) => {
			// Exercise base prices outside the scheduled peak windows.
			t.mock.method(Date, 'now', () => Date.UTC(2026, 11, 28, 12));
			const protocol = protocols.get(api);
			assert.ok(protocol, 'Missing protocol fixture: ' + api);

			async function sweep(server?: Loopback) {
				let compared = false;

				for (const original of models) {
					const model = server
						? { ...original, baseUrl: server.url }
						: original;

					try {
						const reason = await exchange(model, true, server);

						if (
							!compared &&
							model.reasoning &&
							reason !== undefined
						) {
							const plain = await exchange(model, false, server);
							compared = !isDeepStrictEqual(reason, plain);
						}
					} catch (cause) {
						throw new Error(model.provider + '/' + model.id, {
							cause,
						});
					}
				}

				if (models.some((m) => m.reasoning))
					assert.ok(
						compared,
						'No reasoning request changed the protocol thinking fields',
					);
			}

			if (api === 'bedrock-converse-stream')
				return with_server(bedrock_frames, (url, requests) =>
					sweep({ url, requests }),
				);
			await sweep();
		},
	);
}
