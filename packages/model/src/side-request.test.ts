import { type SimpleStreamOptions } from '@svarness/ai';
import {
	scripted_assistant_message,
	type ScriptedResponseStep,
} from '@svarness/ai/testing';
import type { RequestRecord } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { scripted_model } from './test/live-model.ts';

async function live(responses: ScriptedResponseStep[]) {
	const model = await scripted_model(responses);

	if (!model.name || !model.suggest)
		throw new Error('The live model asks for names and suggestions.');

	return {
		name: model.name.bind(model),
		suggest: model.suggest.bind(model),
	};
}

async function failure(promise: Promise<unknown>) {
	try {
		await promise;
	} catch (error) {
		return error;
	}
}

const exchange = [
	{ role: 'user' as const, text: 'why is the query slow' },
	{ role: 'assistant' as const, text: 'It has no index on user_id.' },
];

const input = (record: (r: RequestRecord) => void) => ({
	messages: exchange,
	signal: new AbortController().signal,
	record,
});

test('a name is cleaned, bounded to 60 tokens and its request reported', async () => {
	const seen: (SimpleStreamOptions | undefined)[] = [];

	const model = await live([
		(_context, options) => {
			seen.push(options);

			return scripted_assistant_message(
				'"Slow Query!"\nbecause of the index',
			);
		},
	]);

	const records: RequestRecord[] = [];

	expect(await model.name(input((r) => records.push(r)))).toBe(
		'slow-query',
	);
	expect(seen[0]?.maxTokens).toBe(60);
	expect(records).toHaveLength(1);
	expect(records[0]).toMatchObject({
		provider: 'fake',
		model: 'plain',
	});
	expect(records[0].input_tokens).toBeGreaterThan(0);
	expect(records[0].error).toBeUndefined();
});

test('an answer with nothing usable in it is no name, though it was a request', async () => {
	const model = await live([scripted_assistant_message('---')]);
	const records: RequestRecord[] = [];

	expect(
		await model.name(input((r) => records.push(r))),
	).toBeUndefined();
	expect(records).toHaveLength(1);
});

test('suggestions send only the last complete exchange and return one clean line', async () => {
	const prompts: unknown[] = [];

	const model = await live([
		({ messages }) => {
			for (const message of messages)
				if (message.role === 'user') prompts.push(message.content);

			return scripted_assistant_message(
				'"add an index"\nthen benchmark it',
			);
		},
	]);

	const records: RequestRecord[] = [];

	const suggestion = await model.suggest({
		...input((r) => records.push(r)),
		messages: [
			{ role: 'user', text: 'older question' },
			{ role: 'assistant', text: 'older reply' },
			...exchange,
			{ role: 'user', text: 'unanswered question' },
			{ role: 'assistant', text: '   ' },
		],
	});

	expect(prompts).toHaveLength(1);

	for (const message of exchange)
		expect(prompts[0]).toContain(message.text);
	expect(prompts[0]).not.toMatch(/older|unanswered/);
	expect(suggestion).toBe('add an index');
	expect(records).toHaveLength(1);
});

test('without a question and a reply there is no suggestion request to bill', async () => {
	const model = await live([]);
	const records: RequestRecord[] = [];

	for (const messages of [[], [exchange[0]], [exchange[1]]]) {
		const result = await model.suggest({
			...input((r) => records.push(r)),
			messages,
		});

		expect(result).toBeUndefined();
	}

	expect(records).toEqual([]);
});

test('a name stopped before it is sent throws and records nothing', async () => {
	const model = await live([
		scripted_assistant_message('slow-query'),
	]);

	const records: RequestRecord[] = [];
	const controller = new AbortController();
	controller.abort();

	expect(
		await failure(
			model.name({
				messages: exchange,
				signal: controller.signal,
				record: (r) => records.push(r),
			}),
		),
	).toBeInstanceOf(Error);
	expect(records).toHaveLength(0);
});

test('a failing provider is reported as failed and throws', async () => {
	const model = await live([
		() => {
			throw new Error('provider down');
		},
	]);

	const records: RequestRecord[] = [];

	expect(
		await failure(model.name(input((r) => records.push(r)))),
	).toBeInstanceOf(Error);
	expect(records).toHaveLength(1);
	expect(records[0].error).toBe('Request failed.');
});
