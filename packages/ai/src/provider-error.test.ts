import assert from 'node:assert/strict';
import { test } from 'node:test';
import { probe_model } from './fixtures.ts';
import { provider_failure } from './provider-error.ts';
import { empty_reply } from './stream.ts';
import { builtin_models } from './runtime.ts';

const failure = {
	...empty_reply(probe_model({ provider: 'openai' })),
	stopReason: 'error' as const,
};

void test('descriptions take priority over status and ambiguous statuses remain unclassified', () => {
	for (const [http_status, errorMessage, expected] of [
		[429, 'Your credit balance is too low', 'billing'],
		[403, 'Invalid API key', 'authentication'],
		[404, 'You do not have access to this model', 'access'],
		[400, 'Model not found', 'model_unavailable'],
		[400, 'Prompt is too long', 'context_overflow'],
		[429, 'Too many requests', 'rate_limit'],
		[402, '', 'billing'],
		[403, '', 'access'],
		[429, '', 'rate_limit'],
		[503, '', 'service_unavailable'],
		[404, 'Unknown route', undefined],
		[412, 'Precondition failed', undefined],
	] as const) {
		const result = provider_failure({
			...failure,
			http_status,
			errorMessage,
		});

		assert.deepEqual(result, {
			provider: 'OpenAI',
			status: http_status,
			kind: expected,
		});
	}
});

void test('an error frame carries its category even without an HTTP failure', async () => {
	const runtime = builtin_models();
	const model = runtime.get_models('anthropic')[0];

	const frame = {
		type: 'error',
		error: { type: 'overloaded_error', message: 'private detail' },
	};

	const stream = runtime.stream_simple(
		model,
		{ messages: [] },
		{
			apiKey: 'test-key',
			fetch: async () =>
				new Response(
					`event: error\ndata: ${JSON.stringify(frame)}\n\n`,
				),
		},
	);

	assert.deepEqual(provider_failure(await stream.result()), {
		provider: 'Anthropic',
		status: undefined,
		kind: 'service_unavailable',
	});
});
