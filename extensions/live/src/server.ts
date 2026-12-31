import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readdir, readFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { extname } from 'node:path';
import { json } from 'node:stream/consumers';
import type { ExtensionContext, ThemePalette } from 'svarness';
import * as v from 'valibot';
import type { Desktop } from './desktop.ts';

const nonblank = v.pipe(v.string(), v.regex(/\S/));
const offer = v.object({ sdp: nonblank });

const delegation = v.object({
	task: nonblank,
	delegation_id: nonblank,
	control: v.optional(nonblank),
});

const content_types = new Map([
	['.html', 'text/html; charset=utf-8'],
	['.css', 'text/css'],
	['.js', 'text/javascript'],
]);

export type LiveBackend = {
	watch_theme: ExtensionContext['ui']['watch_theme'];
	acquire(signal: AbortSignal): Promise<Desktop>;
	exchange(sdp: string, signal: AbortSignal): Promise<string>;
	delegate(
		task: string,
		signal: AbortSignal,
		replies: {
			signal: AbortSignal;
			tools?: Desktop['tools'];
			deliver: (text: string) => void;
		},
	): Promise<string>;
};

function page_styles(theme: Readonly<ThemePalette>) {
	const { family, weight, ligatures } = theme.typography ?? {};
	const rgb = parseInt(theme.background.slice(1), 16);

	const brightness =
		0.2126 * (rgb >> 16) +
		0.7152 * ((rgb >> 8) & 255) +
		0.0722 * (rgb & 255);

	return {
		'color-scheme': brightness > 140 ? 'light' : 'dark',
		'--bg': theme.background,
		'--surface': theme.surface,
		'--text': theme.text,
		'--muted': theme.muted,
		'--accent': theme.accent,
		'--border': theme.border,
		'--success': theme.success,
		'--warning': theme.warning,
		'--danger': theme.danger,
		'--user': theme.user,
		'--mono': family
			? JSON.stringify(family) + ', monospace'
			: 'monospace',
		'--font-weight': String(weight ?? 'normal'),
		'--ligatures': ligatures === false ? 'none' : 'normal',
	};
}

function respond(
	res: ServerResponse,
	status: number,
	body: { error: string } | { sdp: string } | { text: string },
) {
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
		| {
				controller: AbortController;
				ready: boolean;
				stream: ServerResponse;
				control?: { id: string; desktop: Desktop };
				access?: Promise<void>;
		  }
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

		if (req.method === 'GET' && path === '/theme') {
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });

			res.flushHeaders();

			const stop = backend.watch_theme((theme) => {
				res.write(
					'data: ' + JSON.stringify(page_styles(theme)) + '\n\n',
				);
			});

			res.once('close', stop);

			return;
		}

		if (req.method === 'GET' && path === '/events') {
			if (call)
				return respond(res, 409, {
					error: 'A Live call is already open.',
				});
			const controller = new AbortController();
			call = { controller, ready: false, stream: res };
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
			!['/session', '/delegate', '/control'].includes(path)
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
			const body = await json(req).catch(() => null);
			signal.throwIfAborted();

			if (path === '/session') {
				if (!v.is(offer, body))
					return respond(res, 400, { error: 'Invalid sdp.' });
				const sdp = await backend.exchange(body.sdp, signal);
				active.ready = true;

				return respond(res, 201, { sdp });
			}

			if (!active.ready)
				return respond(res, 409, {
					error: 'Live session not connected.',
				});

			if (path === '/control') {
				if (active.access)
					return respond(res, 409, {
						error: 'Control already requested.',
					});
				// The request stays open until the caller or Desktop revokes control.
				active.access = backend
					.acquire(signal)
					.then(async (desktop) => {
						try {
							const lifetime = AbortSignal.any([
								signal,
								desktop.signal,
							]);

							lifetime.throwIfAborted();
							const id = randomBytes(24).toString('base64url');
							active.control = { id, desktop };
							res.writeHead(200, { 'X-Control': id });
							res.write('active');
							await once(lifetime, 'abort');
						} finally {
							active.control = undefined;
							await desktop.release();
						}
					});

				try {
					await active.access;
					res.end();
				} finally {
					active.access = undefined;
				}

				return;
			}

			if (!v.is(delegation, body))
				return respond(res, 400, { error: 'Invalid task.' });

			// Replies can arrive after this POST has finished. Only the browser
			// stream that requested the work may receive them.
			const text = await backend.delegate(body.task, signal, {
				signal: active.controller.signal,
				tools:
					active.control?.id === body.control
						? active.control?.desktop.tools
						: undefined,
				deliver(text) {
					if (
						active.controller.signal.aborted ||
						active.stream.destroyed
					)
						return;
					const event = { delegation_id: body.delegation_id, text };
					active.stream.write(
						'data: ' + JSON.stringify(event) + '\n\n',
					);
				},
			});

			respond(res, 200, { text });
		} catch (error) {
			if (res.headersSent) return res.end();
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
		async stop() {
			const access = call?.access;
			call?.controller.abort();
			server.close();
			server.closeAllConnections();
			await access?.catch(() => {});
		},
	};
}
