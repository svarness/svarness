/**
 * Behaviour of the fake provider: queues, streaming, abort, usage and
 * provider plumbing. Integration against the host lives in the host's own
 * tests; this file only checks what scripted owns.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	scripted_assistant_message,
	scripted_provider,
	scripted_text,
	scripted_thinking,
	scripted_tool_call,
} from './testing.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantStream,
	Context,
	Model,
	Provider,
	SimpleStreamOptions,
} from './types.ts';

function ask(
	provider: Provider,
	model: Model,
	context: Context = { messages: [] },
	options: SimpleStreamOptions = {},
): AssistantStream {
	assert.ok(
		provider.streamSimple instanceof Function,
		'scripted provider streams its own models',
	);

	return provider.streamSimple(model, context, options);
}

async function collect(stream: AssistantStream) {
	const events: AssistantMessageEvent[] = [];

	for await (const event of stream) events.push(event);

	return events;
}

function reply_text(message: AssistantMessage) {
	return message.content
		.map((block) => (block.type === 'text' ? block.text : ''))
		.join('');
}

function deltas(events: AssistantMessageEvent[], type: 'text_delta') {
	return events.flatMap((event) =>
		event.type === type ? [event.delta] : [],
	);
}

void test('queued replies stream in order and their deltas rebuild the text', async () => {
	const scripted = scripted_provider();
	const model = scripted.get_model();

	scripted.set_responses([
		scripted_assistant_message('Hello there'),
		scripted_assistant_message(
			[
				scripted_thinking('Check the file.'),
				scripted_text('Done.'),
				scripted_tool_call('read', { path: 'a' }, { id: 'call-1' }),
			],
			{ stopReason: 'toolUse' },
		),
	]);
	assert.equal(scripted.get_pending_response_count(), 2);

	const first = ask(scripted.provider, model);
	const first_events = await collect(first);
	const first_message = await first.result();

	assert.equal(reply_text(first_message), 'Hello there');
	assert.equal(
		deltas(first_events, 'text_delta').join(''),
		'Hello there',
	);
	assert.equal(first_events.at(-1)?.type, 'done');
	assert.equal(first_message.stopReason, 'stop');
	assert.equal(first_message.api, model.api);
	assert.equal(first_message.provider, model.provider);
	assert.equal(first_message.model, model.id);

	const second = ask(scripted.provider, model);
	const events = await collect(second);
	const message = await second.result();

	assert.deepEqual(
		message.content.map((block) => block.type),
		['thinking', 'text', 'toolCall'],
	);
	assert.equal(message.stopReason, 'toolUse');
	const call = message.content[2];
	assert.equal(
		call.type === 'toolCall' ? call.id : undefined,
		'call-1',
	);
	assert.equal(deltas(events, 'text_delta').join(''), 'Done.');
	assert.ok(events.some((event) => event.type === 'thinking_end'));
	assert.ok(events.some((event) => event.type === 'toolcall_delta'));
	assert.equal(scripted.state.call_count, 2);
	assert.equal(scripted.get_pending_response_count(), 0);
});

void test('an empty queue answers with the documented error instead of hanging', async () => {
	const scripted = scripted_provider();
	const stream = ask(scripted.provider, scripted.get_model());

	await collect(stream);
	const message = await stream.result();

	assert.equal(message.stopReason, 'error');
	assert.match(
		message.errorMessage ?? '',
		/No more scripted responses queued/,
	);
	assert.equal(
		message.usage.totalTokens,
		message.usage.input + message.usage.output,
	);
});

void test('a scripted factory sees the context, options, call count and request model', async () => {
	const scripted = scripted_provider({
		provider: 'fake',
		models: [{ id: 'thinker', reasoning: true }, { id: 'plain' }],
	});

	const model = scripted.get_model('plain');

	const seen: {
		messages: number;
		options: SimpleStreamOptions | undefined;
		calls: number;
		model: string;
	}[] = [];

	scripted.set_responses([
		async (context, options, state, chosen) => {
			seen.push({
				messages: context.messages.length,
				options,
				calls: state.call_count,
				model: chosen.id,
			});

			return scripted_assistant_message('ok');
		},
	]);

	const stream = ask(
		scripted.provider,
		model,
		{ messages: [{ role: 'user', content: 'hi', timestamp: 0 }] },
		{ sessionId: 'session-1', reasoning: 'high' },
	);

	await collect(stream);
	await stream.result();

	assert.deepEqual(seen, [
		{
			messages: 1,
			options: { sessionId: 'session-1', reasoning: 'high' },
			calls: 1,
			model: 'plain',
		},
	]);
});

void test('model definitions become provider models with scripted defaults', () => {
	const scripted = scripted_provider({
		provider: 'fake',
		api: 'fake-api',
		models: [
			{ id: 'plain' },
			{
				id: 'priced',
				name: 'Priced',
				reasoning: true,
				input: ['text'],
				cost: {
					input: 3,
					output: 15,
					cacheRead: 0.3,
					cacheWrite: 3.75,
				},
				contextWindow: 1000,
				maxTokens: 100,
				rank: 2,
				label: 'preset',
			},
		],
	});

	const [plain, priced] = scripted.models;

	assert.equal(scripted.provider.id, 'fake');
	assert.equal(scripted.provider.name, 'fake');
	assert.equal(scripted.provider.auth.apiKey?.name, 'Scripted');
	assert.equal(scripted.provider.auth.oauth, undefined);
	assert.equal(scripted.get_model().id, 'plain');
	assert.equal(plain?.name, 'plain');
	assert.equal(plain?.api, 'fake-api');
	assert.equal(plain?.provider, 'fake');
	assert.equal(plain?.baseUrl, 'http://localhost:0');
	assert.equal(plain?.reasoning, false);
	assert.deepEqual(plain?.input, ['text', 'image']);
	assert.equal(plain?.contextWindow, 128_000);
	assert.equal(plain?.maxTokens, 16_384);
	assert.deepEqual(plain?.cost, {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
	});
	assert.equal(priced?.reasoning, true);
	assert.deepEqual(priced?.input, ['text']);
	assert.equal(priced?.contextWindow, 1000);
	assert.equal(priced?.maxTokens, 100);
	assert.equal(priced?.rank, 2);
	assert.equal(priced?.label, 'preset');
	assert.equal(scripted.get_model('priced').id, 'priced');
	assert.equal(scripted.provider.getModels().length, 2);
	assert.throws(
		() => scripted.get_model('missing'),
		/No scripted model missing/,
	);
});

void test('a default provider lists one model named Scripted Model', () => {
	const scripted = scripted_provider();
	const [model] = scripted.models;

	assert.equal(scripted.api, 'scripted');
	assert.equal(scripted.provider.id, 'scripted');
	assert.equal(model?.id, 'scripted-1');
	assert.equal(model?.name, 'Scripted Model');
	assert.deepEqual(model?.input, ['text', 'image']);
});

void test('abort ends a pending reply as aborted, before and while the reply is scripted', async () => {
	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const late = new AbortController();
	const scripted = scripted_provider();

	scripted.set_responses([
		async () => {
			started.resolve();
			await finish.promise;

			return scripted_assistant_message('late');
		},
	]);

	const late_stream = ask(
		scripted.provider,
		scripted.get_model(),
		{ messages: [] },
		{ signal: late.signal },
	);

	await started.promise;
	late.abort();
	finish.resolve();

	const late_message = await late_stream.result();

	assert.equal(late_message.stopReason, 'aborted');
	assert.equal(late_message.errorMessage, 'Request was aborted');

	const during = new AbortController();
	const aborting = scripted_provider();

	aborting.set_responses([
		() => {
			during.abort();

			return scripted_assistant_message('partial');
		},
	]);

	const during_stream = ask(
		aborting.provider,
		aborting.get_model(),
		{ messages: [] },
		{ signal: during.signal },
	);

	await collect(during_stream);

	assert.equal((await during_stream.result()).stopReason, 'aborted');
});

void test('usage estimates prompt and reply tokens and reports a cached prompt', async () => {
	const scripted = scripted_provider();
	const model = scripted.get_model();

	const context: Context = {
		messages: [{ role: 'user', content: 'question', timestamp: 0 }],
	};

	scripted.set_responses([
		scripted_assistant_message('answer one'),
		scripted_assistant_message('answer two'),
		scripted_assistant_message('answer three'),
	]);

	const plain = ask(scripted.provider, model, context, {
		cacheRetention: 'none',
	});

	await collect(plain);
	const plain_message = await plain.result();

	assert.equal(
		plain_message.usage.output,
		Math.ceil('answer one'.length / 4),
	);
	assert.ok(plain_message.usage.input > 0);
	assert.equal(plain_message.usage.cacheRead, 0);
	assert.equal(plain_message.usage.cacheWrite, 0);
	assert.equal(
		plain_message.usage.totalTokens,
		plain_message.usage.input + plain_message.usage.output,
	);
	assert.equal(plain_message.usage.cost.total, 0);

	const first = ask(scripted.provider, model, context, {
		sessionId: 'cache',
	});

	await collect(first);
	const first_message = await first.result();

	assert.equal(first_message.usage.input, 0);
	assert.equal(first_message.usage.cacheRead, 0);
	assert.equal(
		first_message.usage.cacheWrite,
		plain_message.usage.input,
	);

	const repeated = ask(scripted.provider, model, context, {
		sessionId: 'cache',
	});

	await collect(repeated);
	const repeated_message = await repeated.result();

	assert.equal(repeated_message.usage.input, 0);
	assert.equal(repeated_message.usage.cacheWrite, 0);
	assert.equal(
		repeated_message.usage.cacheRead,
		plain_message.usage.input,
	);
	assert.equal(
		repeated_message.usage.totalTokens,
		repeated_message.usage.cacheRead + repeated_message.usage.output,
	);
});

void test('prices come from the model cost rates, so a priced model reports a cost', async () => {
	const scripted = scripted_provider({
		models: [
			{
				id: 'priced',
				cost: {
					input: 3,
					output: 15,
					cacheRead: 0.3,
					cacheWrite: 3.75,
				},
			},
		],
	});

	scripted.set_responses([scripted_assistant_message('answer')]);

	const stream = ask(scripted.provider, scripted.get_model(), {
		messages: [{ role: 'user', content: 'question', timestamp: 0 }],
	});

	await collect(stream);
	const message = await stream.result();

	assert.ok(message.usage.cost.input > 0);
	assert.ok(message.usage.cost.output > 0);
	assert.ok(message.usage.cost.total > 0);
});

void test('set_responses replaces the queue and append_responses adds to it', async () => {
	const scripted = scripted_provider();
	const model = scripted.get_model();

	scripted.set_responses([scripted_assistant_message('a')]);
	scripted.append_responses([scripted_assistant_message('b')]);
	assert.equal(scripted.get_pending_response_count(), 2);

	scripted.set_responses([scripted_assistant_message('c')]);
	assert.equal(scripted.get_pending_response_count(), 1);

	const stream = ask(scripted.provider, model);
	await collect(stream);
	assert.equal(reply_text(await stream.result()), 'c');
	assert.equal(scripted.get_pending_response_count(), 0);
});

void test('the provider is a plain object, so a test can spread it and replace auth', () => {
	const scripted = scripted_provider();

	const replaced: Provider = {
		...scripted.provider,
		auth: { oauth: { name: 'Test' } },
	};

	assert.equal(replaced.id, 'scripted');
	assert.equal(replaced.auth.apiKey, undefined);
	assert.equal(replaced.getModels().length, 1);
	assert.equal(replaced.streamSimple instanceof Function, true);
});

void test('error and length stop reasons pass through unchanged', async () => {
	const scripted = scripted_provider();

	scripted.set_responses([
		scripted_assistant_message('', {
			stopReason: 'error',
			errorMessage: 'private detail',
		}),
		scripted_assistant_message('cut', { stopReason: 'length' }),
	]);

	const failed = ask(scripted.provider, scripted.get_model());
	const failed_events = await collect(failed);
	const failed_message = await failed.result();

	assert.equal(failed_message.stopReason, 'error');
	assert.equal(failed_message.errorMessage, 'private detail');
	assert.equal(failed_events.at(-1)?.type, 'error');

	const cut = ask(scripted.provider, scripted.get_model());
	await collect(cut);

	assert.equal((await cut.result()).stopReason, 'length');
});

void test('a throwing factory becomes an error reply without usage', async () => {
	const scripted = scripted_provider();

	scripted.set_responses([
		() => {
			throw new Error('boom');
		},
	]);

	const stream = ask(scripted.provider, scripted.get_model());
	await collect(stream);
	const message = await stream.result();

	assert.equal(message.stopReason, 'error');
	assert.equal(message.errorMessage, 'boom');
	assert.equal(message.usage.totalTokens, 0);
});

void test('concurrent requests take their steps in queue order', async () => {
	const scripted = scripted_provider();
	const model = scripted.get_model();

	scripted.set_responses([
		scripted_assistant_message('one'),
		scripted_assistant_message('two'),
	]);

	const [first, second] = await Promise.all([
		ask(scripted.provider, model).result(),
		ask(scripted.provider, model).result(),
	]);

	assert.deepEqual(
		[reply_text(first), reply_text(second)],
		['one', 'two'],
	);
});

void test('text deltas never split a surrogate pair', async () => {
	const text = '🌍'.repeat(20);
	const scripted = scripted_provider();

	scripted.set_responses([scripted_assistant_message(text)]);
	const stream = ask(scripted.provider, scripted.get_model());
	const events = await collect(stream);
	const pieces = deltas(events, 'text_delta');

	assert.equal(pieces.join(''), text);

	for (const piece of pieces) {
		assert.doesNotMatch(piece, /^[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
		assert.doesNotMatch(
			piece,
			/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]$/,
		);
	}
});

void test('tool call ids are unique unless a test names one', () => {
	const first = scripted_tool_call('read', { path: 'a' });
	const second = scripted_tool_call('read', { path: 'a' });
	const named = scripted_tool_call('read', {}, { id: 'call-9' });

	assert.notEqual(first.id, second.id);
	assert.match(first.id, /^tool:/);
	assert.equal(named.id, 'call-9');
	assert.deepEqual(named.arguments, {});
});
