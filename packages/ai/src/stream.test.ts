import assert from 'node:assert/strict';
import test from 'node:test';
import {
	cleanup_session_resources,
	make_stream,
	register_session_resource_cleanup,
} from './stream.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Model,
	ToolCall,
} from './types.ts';

import { probe_model as test_model } from './fixtures.ts';

function reply(
	model: Model,
	overrides: Partial<AssistantMessage> = {},
): AssistantMessage {
	return {
		role: 'assistant',
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [],
		usage: {
			input: 3,
			output: 2,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 5,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: 'stop',
		timestamp: Date.now(),
		...overrides,
	};
}

async function collect(stream: AsyncIterable<AssistantMessageEvent>) {
	const events: AssistantMessageEvent[] = [];

	for await (const event of stream) events.push(event);

	return events;
}

void test('a producer that only returns a reply still yields start, done and a result', async () => {
	const model = test_model();
	const message = reply(model);
	const stream = make_stream(model, async () => message);
	const events = await collect(stream);

	assert.deepEqual(
		events.map((event) => event.type),
		['start', 'done'],
	);
	assert.equal(await stream.result(), message);
});

void test('result resolves without anybody iterating the stream', async () => {
	const model = test_model();
	const message = reply(model);
	let emitted = 0;

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'text_delta', delta: 'hi' });
		emitted += 1;

		return message;
	});

	assert.equal(await stream.result(), message);
	assert.equal(emitted, 1);
});

void test('a returned error reply ends with an error event and the same result', async () => {
	const model = test_model();

	const message = reply(model, {
		stopReason: 'error',
		errorMessage: 'provider said no',
	});

	const stream = make_stream(model, async () => message);
	const events = await collect(stream);

	assert.deepEqual(
		events.map((event) => event.type),
		['start', 'error'],
	);

	const last = events.at(-1);

	assert.ok(last?.type === 'error');
	assert.equal(last.reason, 'error');
	assert.equal(last.error.stopReason, 'error');
	assert.equal(
		(await stream.result()).errorMessage,
		'provider said no',
	);
});

void test('a returned aborted reply ends with an aborted error event', async () => {
	const model = test_model();
	const message = reply(model, { stopReason: 'aborted' });
	const stream = make_stream(model, async () => message);
	const events = await collect(stream);
	const last = events.at(-1);

	assert.ok(last?.type === 'error');
	assert.equal(last.reason, 'aborted');
	assert.equal((await stream.result()).stopReason, 'aborted');
});

void test('a reply without a stop reason becomes an error, not a successful done', async () => {
	const model = test_model();

	const stream = make_stream(model, async () =>
		reply(model, { stopReason: 'pending' }),
	);

	const last = (await collect(stream)).at(-1);

	assert.ok(last?.type === 'error');
	assert.match(last.error.errorMessage ?? '', /stop reason/);
	assert.equal((await stream.result()).stopReason, 'error');
});

void test('a thrown error keeps the content so far and reports its message', async () => {
	const model = test_model();

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'text_delta', delta: 'partial answer' });

		throw new Error('socket closed');
	});

	const events = await collect(stream);
	const last = events.at(-1);

	assert.ok(last?.type === 'error');
	assert.equal(last.error.stopReason, 'error');
	assert.equal(last.error.errorMessage, 'socket closed');
	assert.deepEqual(last.error.content, [
		{ type: 'text', text: 'partial answer' },
	]);
	assert.equal(last.error.usage.totalTokens, 0);
	assert.equal((await stream.result()).stopReason, 'error');
});

void test('a thrown AbortError ends as aborted with usage', async () => {
	const model = test_model();

	const stream = make_stream(model, async () => {
		throw Object.assign(new Error('The operation was aborted'), {
			name: 'AbortError',
		});
	});

	const last = (await collect(stream)).at(-1);

	assert.ok(last?.type === 'error');
	assert.equal(last.reason, 'aborted');
	assert.equal(last.error.errorMessage, 'Request was aborted');
	assert.equal(last.error.usage.input, 0);
	assert.equal((await stream.result()).stopReason, 'aborted');
});

void test('an abort after the producer resolves still ends as aborted', async () => {
	const model = test_model();
	const stop = new AbortController();

	const stream = make_stream(
		model,
		async (emit) => {
			emit({ type: 'text_delta', delta: 'late' });
			stop.abort();

			return reply(model, { stopReason: 'stop' });
		},
		{ signal: stop.signal },
	);

	const last = (await collect(stream)).at(-1);

	assert.ok(last?.type === 'error');
	assert.equal(last.reason, 'aborted');
	assert.deepEqual(last.error.content, [
		{ type: 'text', text: 'late' },
	]);
	assert.equal((await stream.result()).stopReason, 'aborted');
});

void test('deltas without a partial grow the running message for consumers', async () => {
	const model = test_model();

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'text_delta', delta: 'Hel' });
		emit({ type: 'text_delta', delta: 'lo' });
		emit({ type: 'text_end', content: 'Hello' });

		return reply(model, {
			content: [{ type: 'text', text: 'Hello' }],
		});
	});

	const events = await collect(stream);

	const deltas = events.filter(
		(event) => event.type === 'text_delta',
	);

	assert.equal(deltas.length, 2);
	assert.deepEqual(deltas[0].partial?.content, [
		{ type: 'text', text: 'Hel' },
	]);
	assert.deepEqual(deltas[1].partial?.content, [
		{ type: 'text', text: 'Hello' },
	]);
	assert.deepEqual(deltas[0].contentIndex, 0);
});

void test('thinking and text blocks keep separate indexes and thinking_end is reported', async () => {
	const model = test_model();

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'thinking_delta', delta: 'check' });
		emit({ type: 'thinking_end', content: 'check the file' });
		emit({ type: 'text_delta', delta: 'done' });

		return reply(model, {
			content: [
				{ type: 'thinking', thinking: 'check the file' },
				{ type: 'text', text: 'done' },
			],
		});
	});

	const events = await collect(stream);

	const thinking_end = events.find(
		(event) => event.type === 'thinking_end',
	);

	const text_delta = events.find(
		(event) => event.type === 'text_delta',
	);

	assert.ok(thinking_end?.type === 'thinking_end');
	assert.equal(thinking_end.content, 'check the file');
	assert.ok(text_delta?.type === 'text_delta');
	assert.equal(text_delta.contentIndex, 1);
	assert.deepEqual(text_delta.partial?.content, [
		{ type: 'thinking', thinking: 'check the file' },
		{ type: 'text', text: 'done' },
	]);
});

void test('a tool call ends from the parsed call, keeping the argument text out of the content', async () => {
	const model = test_model();

	const call: ToolCall = {
		type: 'toolCall',
		id: 'call-1',
		name: 'read',
		arguments: { path: 'a.ts' },
	};

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'toolcall_start' });
		emit({ type: 'toolcall_delta', delta: '{"path":' });
		emit({ type: 'toolcall_delta', delta: '"a.ts"}' });
		emit({ type: 'toolcall_end', toolCall: call });

		return reply(model, { stopReason: 'toolUse', content: [call] });
	});

	const events = await collect(stream);

	const delta = events.find(
		(event) => event.type === 'toolcall_delta',
	);

	const end = events.find((event) => event.type === 'toolcall_end');
	const done = events.at(-1);

	assert.ok(delta?.type === 'toolcall_delta');
	assert.deepEqual(delta.partial?.content, [
		{ type: 'toolCall', id: '', name: '', arguments: {} },
	]);
	assert.ok(end?.type === 'toolcall_end');
	assert.deepEqual(end.partial?.content, [call]);
	assert.ok(done?.type === 'done');
	assert.equal(done.reason, 'toolUse');
});

void test('a partial supplied by the producer is kept as it is', async () => {
	const model = test_model();

	const own = reply(model, {
		content: [{ type: 'text', text: 'from same ' }],
	});

	own.content = [{ type: 'text', text: 'mine' }];

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'text_delta', delta: 'ignored', partial: own });

		return own;
	});

	const events = await collect(stream);
	const delta = events.find((event) => event.type === 'text_delta');

	assert.ok(delta?.type === 'text_delta');
	assert.equal(delta.partial, own);
	assert.deepEqual(delta.partial?.content, [
		{ type: 'text', text: 'mine' },
	]);
});

void test('a producer never ends the stream itself: its own done and error events are dropped', async () => {
	const model = test_model();
	const message = reply(model);
	var forged = reply(model, { stopReason: 'error' });

	const stream = make_stream(model, async (emit) => {
		emit({ type: 'done', reason: 'stop', message: forged });
		emit({ type: 'error', reason: 'error', error: forged });
		emit({ type: 'start', partial: forged });

		return message;
	});

	const events = await collect(stream);

	assert.deepEqual(
		events.map((event) => event.type),
		['start', 'done'],
	);
	assert.equal(await stream.result(), message);
});

void test('length and deferred end as done with their own reason', async () => {
	const model = test_model();

	for (const stop_reason of ['length', 'deferred'] as const) {
		const stream = make_stream(model, async () =>
			reply(model, { stopReason: stop_reason }),
		);

		const last = (await collect(stream)).at(-1);

		assert.ok(last?.type === 'done');
		assert.equal(last.reason, stop_reason);
	}
});

void test('no event reaches a consumer after the terminal one', async () => {
	const model = test_model();

	const stream = make_stream(model, async (emit) => {
		const message = reply(model);

		emit({ type: 'text_delta', delta: 'a' });

		return message;
	});

	const events = await collect(stream);

	assert.equal(events.at(-1)?.type, 'done');
	assert.equal(
		events.filter((event) => event.type === 'done').length,
		1,
	);
});

void test('session cleanups run by id until unregistered, and one failure does not skip the rest', () => {
	const seen: (string | undefined)[] = [];

	const remove = register_session_resource_cleanup((id) =>
		seen.push(id),
	);

	const remove_failing = register_session_resource_cleanup(() => {
		throw new Error('cleanup failed');
	});

	assert.throws(
		() => cleanup_session_resources('agent'),
		(error: Error) => error instanceof AggregateError,
	);
	assert.deepEqual(seen, ['agent']);

	remove();
	assert.throws(
		() => cleanup_session_resources('agent'),
		(error: Error) => error instanceof AggregateError,
	);
	assert.deepEqual(seen, ['agent']);

	remove_failing();
	cleanup_session_resources('agent');
	assert.deepEqual(seen, ['agent']);
});
