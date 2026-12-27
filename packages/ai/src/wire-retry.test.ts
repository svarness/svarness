import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { fake_client } from './adapter-fixtures.ts';
import { probe_model } from './fixtures.ts';
import type { SimpleStreamOptions } from './types.ts';
import { is_string } from './wire-values.ts';
import { post_json } from './wire.ts';

const model = probe_model();

const reset = Object.assign(new Error('read ECONNRESET'), {
	code: 'ECONNRESET',
});

function post(options: SimpleStreamOptions, url = model.baseUrl) {
	return post_json(url, { model: model.id }, {}, model, options);
}

void test('a socket closed before the response is retried', async () => {
	let calls = 0;

	const server = createServer((request, reply) => {
		request.resume();

		if (++calls === 1) return request.socket.destroy();
		reply.end('ok');
	});

	server.listen(0, '127.0.0.1');
	await once(server, 'listening');

	try {
		const address = server.address();
		assert.ok(address && !is_string(address));

		const response = await post(
			{ maxRetries: 1 },
			`http://127.0.0.1:${address.port}/chat`,
		);

		assert.equal(await response.text(), 'ok');
		assert.equal(calls, 2);
	} finally {
		server.closeAllConnections();
		server.close();
	}
});

void test('a wrapped reset and a subsequent HTTP error share the retry budget', async () => {
	const client = fake_client(() => {
		if (client.requests.length === 1)
			throw new TypeError('fetch failed', { cause: reset });

		return new Response(null, { status: 503 });
	});

	await assert.rejects(
		post({ fetch: client.fetch_function, maxRetries: 1 }),
		/HTTP 503/,
	);
	assert.equal(client.requests.length, 2);
	assert.deepEqual(client.requests[1].body, client.requests[0].body);
});

void test('a disabled retry, a delay over budget or a non-network failure stops immediately', async () => {
	for (const [error, options] of [
		[reset, { maxRetries: 0 }],
		[reset, { maxRetryDelayMs: 1 }],
		[new Error('cannot build request'), { maxRetries: 1 }],
	] as const) {
		const client = fake_client(() => {
			throw error;
		});

		await assert.rejects(
			post({ fetch: client.fetch_function, ...options }),
			error,
		);
		assert.equal(client.requests.length, 1);
	}
});

void test('cancelling during backoff prevents another attempt', async () => {
	const controller = new AbortController();

	const client = fake_client(() => {
		throw reset;
	});

	const pending = post({
		fetch: client.fetch_function,
		signal: controller.signal,
	});

	const rejected = assert.rejects(pending, { name: 'AbortError' });

	await setImmediate();
	controller.abort();
	await rejected;
	assert.equal(client.requests.length, 1);
});
