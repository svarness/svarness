import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fake_client } from './adapter-fixtures.ts';
import { probe_model } from './fixtures.ts';
import { builtin_models } from './runtime.ts';
import { scripted_assistant_message } from './testing.ts';
import type { Context, Model } from './types.ts';
import { is_object } from './wire-values.ts';

const openrouter = probe_model({
	api: 'openai-completions',
	provider: 'openrouter',
	baseUrl: 'https://openrouter.ai/api/v1',
	contextWindow: 1_000_000,
	maxTokens: 262_144,
});

function user(content: string): Context {
	return { messages: [{ role: 'user', content, timestamp: 0 }] };
}

async function request(
	model: Model,
	context: Context,
	maxTokens?: number,
) {
	// Capture the outgoing body; no response stream is needed.
	const client = fake_client(
		() => new Response(null, { status: 400 }),
	);

	await builtin_models()
		.stream_simple(model, context, {
			apiKey: 'sk-test',
			fetch: client.fetch_function,
			maxTokens,
		})
		.result();

	return client.requests[0].body;
}

void test('chat defaults to the model output limit and respects an explicit cap', async () => {
	const context = user('hi');
	const standard = await request(openrouter, context);
	const shorter = await request(openrouter, context, 2048);

	assert.equal(standard.max_completion_tokens, 262_144);
	assert.equal(shorter.max_completion_tokens, 2048);
});

void test('a shared input/output window leaves room for the prompt and messages', async () => {
	const small = {
		...openrouter,
		contextWindow: 32_000,
		maxTokens: 32_000,
	};

	const context = user('x'.repeat(3500));

	const body = await request(small, {
		systemPrompt: 'y'.repeat(350),
		...context,
	});

	assert.equal(body.max_completion_tokens, 26_804);
});

void test('the latest usage covers the prefix unless a newer summary was inserted', async () => {
	const reply = scripted_assistant_message('ok', { timestamp: 1 });
	reply.usage.totalTokens = 100_000;
	const model = { ...openrouter, contextWindow: 150_000 };

	const summary = {
		role: 'system' as const,
		content: 'summary',
		timestamp: 0,
	};

	const context = {
		messages: [summary, reply, ...user('hi').messages],
	};

	const measured = await request(model, context);
	assert.equal(measured.max_completion_tokens, 34_998);

	summary.timestamp = 2;
	const estimated = await request(model, context);
	assert.equal(estimated.max_completion_tokens, 145_900);
});

void test('Radius forwards options without injecting a default limit', async () => {
	const model = probe_model({
		provider: 'radius',
		api: 'pi-messages',
	});

	const body = await request(model, user('hi'));

	assert.ok(is_object(body.options));
	assert.equal('maxTokens' in body.options, false);
});
