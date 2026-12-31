import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { node_fetch, proxied_fetch } from './http.ts';

async function serve(
	handle: (req: IncomingMessage, res: ServerResponse) => void,
) {
	const server: Server = createServer(handle);
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	onTestFinished(() => {
		server.closeAllConnections();
		server.close();
	});

	return server;
}

function port(server: Server) {
	const address = server.address();

	if (!(address instanceof Object))
		throw new Error('The server has no port.');

	return address.port;
}

test('a request over a Unix socket reaches the server and its reply comes back', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'svarness-http-'));
	const path = join(dir, 'peer.sock');
	const seen: string[] = [];

	const server = createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (chunk: Buffer) => chunks.push(chunk));

		req.on('end', () => {
			seen.push(
				`${req.method} ${req.url} ${Buffer.concat(chunks).toString()} ${req.headers.connection}`,
			);

			res
				.writeHead(201, { 'x-reply': 'yes' })
				.end(JSON.stringify({ ok: true }));
		});
	});

	server.listen(path);
	await once(server, 'listening');

	try {
		const reply = await node_fetch(
			'http://localhost/hello?x=1',
			{
				method: 'POST',
				body: 'ping',
				headers: { connection: 'close' },
			},
			{ socket_path: path },
		);

		expect(reply.status).toBe(201);
		expect(reply.headers.get('x-reply')).toBe('yes');
		expect(await reply.json()).toEqual({ ok: true });
		expect(seen).toEqual(['POST /hello?x=1 ping close']);
	} finally {
		server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

test('a Unix socket nobody listens on fails with ECONNREFUSED', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'svarness-http-'));

	try {
		await expect(
			node_fetch(
				'http://localhost/',
				{},
				{
					socket_path: join(dir, 'gone.sock'),
				},
			),
		).rejects.toMatchObject({
			code: expect.stringMatching(/ENOENT|ECONNREFUSED/),
		});
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
});

test('an abort ends a request that is waiting for its reply', async () => {
	const server = await serve(() => {});

	const controller = new AbortController();

	const waiting = node_fetch(`http://127.0.0.1:${port(server)}/`, {
		signal: controller.signal,
	});

	setTimeout(() => controller.abort(new Error('stop')), 20);
	await expect(waiting).rejects.toThrow('stop');
});

test('an abort ends a body that is still arriving', async () => {
	const server = await serve((_req, res) => {
		res.writeHead(200).write('first');
	});

	const controller = new AbortController();

	const reply = await node_fetch(
		`http://127.0.0.1:${port(server)}/`,
		{
			signal: controller.signal,
		},
	);

	const reading = reply.text();
	setTimeout(() => controller.abort(new Error('stop')), 20);
	await expect(reading).rejects.toBeDefined();
});

test('a gzip reply is decoded as built-in fetch would', async () => {
	const server = await serve((_req, res) => {
		res
			.writeHead(200, { 'content-encoding': 'gzip' })
			.end(gzipSync('squeezed'));
	});

	const reply = await node_fetch(`http://127.0.0.1:${port(server)}/`);

	expect(await reply.text()).toBe('squeezed');
	expect(reply.headers.get('content-encoding')).toBeNull();
});

test('proxied_fetch sends a request through the proxy and not to the host', async () => {
	const seen: string[] = [];

	const proxy = await serve((req, res) => {
		seen.push(
			`${req.method} ${req.url} ${req.headers['proxy-authorization']}`,
		);
		res.end('from the proxy');
	});

	const send = proxied_fetch(
		`http://user:pass@127.0.0.1:${port(proxy)}`,
	);

	const reply = await send('http://target.invalid/v1/chat', {
		method: 'POST',
		body: '{}',
	});

	expect(await reply.text()).toBe('from the proxy');

	expect(seen).toEqual([
		`POST http://target.invalid/v1/chat Basic ${btoa('user:pass')}`,
	]);
});

test('proxied_fetch asks the proxy to CONNECT for an https host', async () => {
	const connects: string[] = [];
	const proxy = await serve(() => {});

	proxy.on('connect', (req, socket) => {
		connects.push(req.url ?? '');
		socket.destroy();
	});

	await expect(
		proxied_fetch(`http://127.0.0.1:${port(proxy)}`)(
			'https://secure.invalid/v1',
		),
	).rejects.toBeDefined();

	expect(connects).toEqual(['secure.invalid:443']);
});

test.each([
	['a socks5 URL', 'socks5://user:secret@127.0.0.1:1080'],
	['a value with no scheme', '127.0.0.1:3128'],
	['garbage', 'not a url'],
])(
	'%s as the proxy is refused and nothing reaches the origin',
	async (_name, proxy) => {
		const seen: string[] = [];

		const origin = await serve((req, res) => {
			seen.push(req.url ?? '');
			res.end('origin');
		});

		let failure: unknown;

		try {
			await proxied_fetch(proxy)(`http://127.0.0.1:${port(origin)}/`);
		} catch (error) {
			failure = error;
		}

		expect(failure).toBeInstanceOf(TypeError);
		expect(String(failure)).toContain('HTTP proxy setting');
		expect(String(failure)).not.toContain('secret');
		expect(seen).toEqual([]);
	},
);

test('a HEAD reply or an empty body that says gzip reads as empty', async () => {
	const server = await serve((req, res) => {
		const empty = req.url === '/zero';

		res.writeHead(200, {
			'content-encoding': 'gzip',
			'content-length': empty ? '0' : '12',
		});

		res.end(
			req.method === 'HEAD' || empty ? undefined : 'x'.repeat(12),
		);
	});

	const base = `http://127.0.0.1:${port(server)}`;

	expect(
		await (await node_fetch(base, { method: 'HEAD' })).text(),
	).toBe('');
	expect(await (await node_fetch(`${base}/zero`)).text()).toBe('');
});

test('a 204 that says gzip reads as empty', async () => {
	const server = await serve((_req, res) => {
		res.writeHead(204, { 'content-encoding': 'gzip' }).end();
	});

	const reply = await node_fetch(`http://127.0.0.1:${port(server)}/`);

	expect(reply.status).toBe(204);
	expect(await reply.text()).toBe('');
});

test('an abort while the body is read rejects with the signal reason', async () => {
	const server = await serve((_req, res) => {
		res.writeHead(200).write('first');
	});

	const controller = new AbortController();
	const reason = new Error('stop reading');

	const reply = await node_fetch(
		`http://127.0.0.1:${port(server)}/`,
		{
			signal: controller.signal,
		},
	);

	const reading = reply.text();
	setTimeout(() => controller.abort(reason), 20);
	await expect(reading).rejects.toBe(reason);
});

test('requests through one proxy reuse its connection', async () => {
	let connections = 0;

	const proxy = await serve((_req, res) => {
		res.end('p');
	});

	proxy.on('connection', () => connections++);
	const send = proxied_fetch(`http://127.0.0.1:${port(proxy)}`);

	for (let i = 0; i < 4; i++)
		await (await send('http://target.invalid/')).text();

	expect(connections).toBe(1);
});
