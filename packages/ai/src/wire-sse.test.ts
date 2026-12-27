import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sse_response } from './adapter-fixtures.ts';
import { sse } from './wire.ts';

void test('SSE reassembles split UTF-8, CRLF and multiline data across byte boundaries', async () => {
	const response = sse_response(
		'data: 東京\r\ndata: two\r\n\r\nevent: done\r\ndata: end\r\n\r\n',
		1,
	);

	assert.deepEqual(await Array.fromAsync(sse(response)), [
		{ event: 'message', data: '東京\ntwo' },
		{ event: 'done', data: 'end' },
	]);
});
