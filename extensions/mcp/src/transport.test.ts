import * as v from 'valibot';
import { expect, test, vi } from 'vite-plus/test';
import { object_value } from './fields.ts';
import {
	McpHttpError,
	StdioTransport,
	StreamableHttpTransport,
} from './transport.ts';
import { STATELESS_PROTOCOL_VERSION } from './versions.ts';

const node = (source: string) =>
	new StdioTransport({
		command: process.execPath,
		args: ['-e', source],
		cwd: process.cwd(),
		env: { MCP_EXAMPLE: 'changed' },
	});

test('stdio decodes split UTF-8, drains the final frame and reports exit after it', async () => {
	const transport = node(`
		process.stdin.once('data', (line) => {
			const data = Buffer.from(JSON.stringify({
				env: process.env.MCP_EXAMPLE, path: process.env.PATH, request: JSON.parse(line),
			}) + '\\r\\n{"last":true}');
			const cut = data.indexOf('🌱') + 1;
			process.stdout.write(data.subarray(0, cut));
			setTimeout(() => process.stdout.end(data.subarray(cut)), 10);
			console.error('server stopped');
			process.stdin.destroy();
			process.exitCode = 2;
		});
	`);

	const closed = Promise.withResolvers<Error>();
	const values: unknown[] = [];

	try {
		await transport.start({
			message: (value) => values.push(value),
			close: closed.resolve,
		});
		await transport.send({ id: 1, name: '🌱' });
		expect((await closed.promise).message).toMatch(
			/code 2.*server stopped/,
		);
		expect(values).toEqual([
			{
				env: 'changed',
				path: process.env.PATH,
				request: { id: 1, name: '🌱' },
			},
			{ last: true },
		]);
	} finally {
		await transport.close();
	}
});

test.skipIf(process.platform === 'win32')(
	'closing a wrapper also stops the server holding its pipes',
	async () => {
		const transport = node(`
		const server = require('node:child_process').spawn(process.execPath,
			['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'inherit', 'inherit'] });
		server.unref();
		console.log(server.pid);
		process.stdin.resume();
	`);

		const started = Promise.withResolvers<number>();
		await transport.start({
			message: (pid) => started.resolve(Number(pid)),
			close: started.reject,
		});
		const pid = await started.promise;

		try {
			await transport.close();
			await vi.waitFor(() =>
				expect(() => process.kill(pid, 0)).toThrow(),
			);
		} finally {
			try {
				process.kill(pid, 'SIGKILL');
			} catch {
				/* already exited */
			}
		}
	},
);

const url = 'https://mcp.example.com/';

const http = (fetch: typeof globalThis.fetch) =>
	new StreamableHttpTransport({
		url,
		headers: { 'X-Client': 'example' },
		fetch,
	});

const initialize = { id: 1, method: 'initialize', jsonrpc: '2.0' };

const initialized = {
	method: 'notifications/initialized',
	jsonrpc: '2.0',
};

const sse = { 'content-type': 'text/event-stream; charset=utf-8' };

test('HTTP shares session and version with the notification stream, requests and DELETE', async () => {
	const requests: Request[] = [];
	const changed = Promise.withResolvers<void>();
	const cancelled = Promise.withResolvers<void>();

	const transport = http(async (input, init) => {
		const request = new Request(input, init);
		requests.push(request);

		if (request.method === 'GET') {
			return new Response(
				new ReadableStream({
					start(controller) {
						controller.enqueue(
							Buffer.from(
								'data: {"method":"notifications/tools/list_changed"}\n\n',
							),
						);
					},
					cancel: () => cancelled.resolve(),
				}),
				{ headers: sse },
			);
		}

		if (request.method === 'DELETE')
			return new Response(null, { status: 204 });
		const { method } = await request.json();

		if (method === 'initialize')
			return Response.json(
				{ id: 1, result: {} },
				{ headers: { 'Mcp-Session-Id': 'abc' } },
			);

		return new Response(null, { status: 202 });
	});

	await transport.start({
		message: (value) => {
			if (v.is(object_value, value) && 'method' in value)
				changed.resolve();
		},
		close: changed.reject,
	});

	try {
		await transport.send(initialize);
		transport.set_protocol_version('2025-06-18');
		await transport.send(initialized);
		await changed.promise;
	} finally {
		await transport.close();
	}

	await cancelled.promise;
	expect(requests.map((r) => r.method)).toEqual([
		'POST',
		'POST',
		'GET',
		'DELETE',
	]);

	for (const request of requests.slice(1)) {
		expect(request.headers.get('Mcp-Session-Id')).toBe('abc');
		expect(request.headers.get('MCP-Protocol-Version')).toBe(
			'2025-06-18',
		);
		expect(request.headers.get('X-Client')).toBe('example');
	}
});

test('HTTP emits multiline SSE notifications and the matching response without waiting for EOF', async () => {
	const transport = http(
		async () =>
			new Response(
				new ReadableStream({
					start(controller) {
						const frame = Buffer.from(
							': ping\r\nevent: message\r\ndata: {"method":\r\ndata: "🌱"}\r\n\r\ndata: {"id":"1","result":{}}\n\n',
						);

						for (const byte of frame)
							controller.enqueue(Uint8Array.of(byte));
					},
				}),
				{ headers: sse },
			),
	);

	const messages: unknown[] = [];
	await transport.start({
		message: (value) => messages.push(value),
		close: () => {},
	});

	try {
		await transport.send(initialize);
		expect(messages).toEqual([
			{ method: '🌱' },
			{ id: '1', result: {} },
		]);
	} finally {
		await transport.close();
	}
});

test('stateless HTTP abandons the initialization session and mirrors the tool name', async () => {
	const requests: Request[] = [];

	const transport = http(async (input, init) => {
		requests.push(new Request(input, init));

		return Response.json(
			{ id: 1, result: {} },
			{ headers: { 'Mcp-Session-Id': 'unused' } },
		);
	});

	await transport.start({ message: () => {}, close: () => {} });
	await transport.send(initialize);
	transport.set_protocol_version(STATELESS_PROTOCOL_VERSION);
	await transport.send({
		id: 1,
		method: 'tools/call',
		params: { name: '🌱' },
	});
	await transport.close();
	expect(requests).toHaveLength(2);
	const headers = requests[1].headers;
	expect(headers.has('Mcp-Session-Id')).toBe(false);
	expect(headers.get('Mcp-Method')).toBe('tools/call');
	expect(headers.get('Mcp-Name')).toBe('=?base64?8J+MsQ==?=');
});

test('HTTP preserves auth failures, HTTP status and request cancellation', async () => {
	const auth = new Error('sign in required');
	let count = 0;

	const transport = http(async (_, init) => {
		if (++count === 1) throw auth;

		if (count === 2) return new Response('rejected', { status: 400 });

		return new Promise<Response>((_, reject) => {
			init?.signal?.addEventListener('abort', () =>
				reject(init.signal?.reason),
			);
		});
	});

	await transport.start({ message: () => {}, close: () => {} });
	await expect(transport.send(initialize)).rejects.toBe(auth);
	await expect(transport.send(initialize)).rejects.toMatchObject({
		status: 400,
		name: McpHttpError.name,
	});
	const controller = new AbortController();
	const cancelled = transport.send(initialize, controller.signal);
	const pending = transport.send(initialize);
	controller.abort();
	await expect(cancelled).rejects.toBe(controller.signal.reason);
	await transport.close();
	await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
});
