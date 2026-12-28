import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { json } from 'node:stream/consumers';

const content_types = new Map([
	['.html', 'text/html; charset=utf-8'],
	['.css', 'text/css'],
	['.js', 'text/javascript'],
]);

export type LiveBackend = {
	exchange(sdp: string, signal: AbortSignal): Promise<string>;
	delegate(task: string, signal: AbortSignal): Promise<string>;
};

function respond(res: ServerResponse, status: number, body: object) {
	res.writeHead(status, { 'Content-Type': 'application/json' });
	res.end(JSON.stringify(body));
}

// One browser call owns the event stream. Losing either end cancels its work.
export async function listen(
	backend: LiveBackend,
	client = new URL('./client/', import.meta.url),
) {
	const token = randomBytes(32).toString('base64url');
	const files = new Map<string, { mime: string; bytes: Buffer }>();
	for (const name of await readdir(client)) {
		const mime = content_types.get(extname(name));

		if (mime)
			files.set(name === 'index.html' ? '/' : '/' + name, {
				mime,
				bytes: await readFile(new URL(name, client)),
			});
	}
	let call:
		| { controller: AbortController; ready: boolean }
		| undefined;
	const server = createServer(async (req, res) => {
		const host = `127.0.0.1:${req.socket.localPort}`;
		const path = req.url ?? '';
		res.setHeader('Cache-Control', 'no-store');
		res.setHeader('Referrer-Policy', 'no-referrer');
		res.setHeader(
			'Content-Security-Policy',
			"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; media-src 'self' blob:",
		);
		if (
			req.headers.host !== host ||
			(req.headers.origin && req.headers.origin !== `http://${host}`)
		) {
			res.writeHead(403).end();
			return;
		}
		const file = files.get(path);
		if (req.method === 'GET' && file) {
			res.writeHead(200, { 'Content-Type': file.mime });
			res.end(file.bytes);
			return;
		}
		if (req.headers.authorization !== `Bearer ${token}`) {
			return respond(res, 403, {
				error: 'Open a fresh window with /live.',
			});
		}
		if (req.method === 'GET' && path === '/events') {
			if (call)
				return respond(res, 409, {
					error: 'A Live call is already open.',
				});
			const controller = new AbortController();
			call = { controller, ready: false };
			res.on('close', () => {
				controller.abort();
				call = undefined;
			});
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.write(': connected\n\n');
			return;
		}
		if (
			req.method !== 'POST' ||
			(path !== '/session' && path !== '/delegate')
		) {
			return respond(res, 404, { error: 'Unknown Live endpoint.' });
		}
		const active = call;
		if (!active)
			return respond(res, 409, { error: 'Start a call first.' });
		const controller = new AbortController();
		const signal = AbortSignal.any([
			active.controller.signal,
			controller.signal,
		]);
		res.on('close', () => controller.abort());
		try {
			const field = path === '/session' ? 'sdp' : 'task';
			const body = await json(req).catch(() => null);
			if (!body || typeof body !== 'object' || !(field in body))
				return respond(res, 400, { error: `Missing ${field}.` });
			const value = Reflect.get(body, field);
			if (typeof value !== 'string' || !value.trim())
				return respond(res, 400, { error: `Invalid ${field}.` });
			signal.throwIfAborted();
			if (field === 'sdp') {
				const sdp = await backend.exchange(value, signal);
				active.ready = true;
				return respond(res, 201, { sdp });
			}
			if (!active.ready)
				return respond(res, 409, {
					error: 'Live session not connected.',
				});
			const text = await backend.delegate(value, signal);
			respond(res, 200, { text });
		} catch (error) {
			respond(res, 502, {
				error:
					error instanceof Error
						? error.message
						: 'Live request failed.',
			});
		}
	});
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	if (!address || typeof address === 'string')
		throw new Error('No Live address.');
	return {
		url: `http://127.0.0.1:${address.port}/#token=${token}`,
		get active() {
			return !!call;
		},
		stop() {
			call?.controller.abort();
			server.close();
			server.closeAllConnections();
		},
	};
}
