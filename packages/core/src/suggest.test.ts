import type { ChatMessage, ChatModel } from '@svarness/domain';
import { until } from '@svarness/domain/testing';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { Conversation } from './conversation.svelte.ts';
import { Suggestion } from './suggest.svelte.ts';

const exchange: ChatMessage[] = [
	{ role: 'user', text: 'why is it slow' },
	{ role: 'assistant', text: 'the query is unbounded' },
];

function model(suggest?: ChatModel['suggest']): ChatModel {
	return {
		async reply({ on_event }) {
			on_event({ type: 'text', delta: 'the query is unbounded' });
		},
		suggest,
	};
}

test('only ask once per exchange, and only when waiting for the user', async () => {
	const asked: number[] = [];

	const source = model(async ({ messages }) => {
		asked.push(messages.length);

		return 'add an index';
	});

	const suggestion = new Suggestion(source, () => true);
	await suggestion.offer(exchange, false);
	expect(asked).toEqual([]);
	await suggestion.offer(exchange, true);
	await suggestion.offer(exchange, true);
	expect(suggestion.text).toBe('add an index');
	await suggestion.offer(
		[...exchange, { role: 'user', text: 'thanks' }],
		true,
	);
	expect(asked).toEqual([2, 3]);
});

test('a missing or failed suggestion leaves the composer empty', async () => {
	for (const source of [
		model(),
		model(async () => undefined),
		model(async () => {
			throw new Error('no network');
		}),
	]) {
		const suggestion = new Suggestion(source, () => true);
		await suggestion.offer(exchange, true);
		expect(suggestion.text).toBe('');
	}
});

test('a suggestion arriving after the user moves on is ignored', async () => {
	let waiting = true;

	const suggestion = new Suggestion(
		model(async () => 'too late'),
		() => waiting,
	);

	const offering = suggestion.offer(exchange, true);
	waiting = false;
	await offering;
	expect(suggestion.text).toBe('');
});

test('switching sessions clears the suggestion and allows another first turn', async () => {
	const chat = new Conversation({
		model: model(async () => 'add an index'),
	});

	onTestFinished(() => chat.dispose());
	await chat.send('why is it slow');
	await until(() => chat.suggestion === 'add an index');
	chat.restore([]);
	expect(chat.suggestion).toBe('');
	await chat.send('what would help');
	await until(() => chat.suggestion === 'add an index');
});

test('switching sessions cancels an in-flight suggestion and ignores a late answer', async () => {
	const started = Promise.withResolvers<AbortSignal>();
	const answer = Promise.withResolvers<string>();

	const chat = new Conversation({
		model: model(({ signal }) => {
			started.resolve(signal);

			return answer.promise;
		}),
	});

	onTestFinished(() => chat.dispose());
	await chat.send('why is it slow');
	const signal = await started.promise;
	chat.restore([]);
	expect(signal.aborted).toBe(true);
	answer.resolve('too late');
	await answer.promise;
	expect(chat.suggestion).toBe('');
});
