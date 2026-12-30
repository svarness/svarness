import type {
	ContextBreakdown,
	TraceRawEvent,
} from '@svarness/domain';
import type { ThemeData } from '@svarness/presentation';
import * as v from 'valibot';
import { create_access } from '../access.ts';
import { build_dashboard } from '../build.ts';
import { listen } from '../node-http.ts';
import {
	observability_api_prefix,
	observability_route,
	type DashboardReports,
} from '../routes/observability.ts';
import {
	max_session_id,
	trace_route,
	type TraceServices,
} from '../routes/trace.ts';
import { json, respond, text } from '../server-http.ts';
import { shell_html } from '../shell.ts';

export type DashboardReaders = TraceServices & {
	current(): string;
	name(): string;
	revision(): number;
	observability: DashboardReports;
	event(session: string, id: number): TraceRawEvent | undefined;
	search_events(session: string, query: string): number[];
	context(): ContextBreakdown | undefined;
};

function revisions(readers: DashboardReaders) {
	const clients = new Set<
		ReadableStreamDefaultController<Uint8Array>
	>();

	let timer: ReturnType<typeof setInterval> | undefined;
	let previous = '';

	function push() {
		try {
			const next = JSON.stringify([
				readers.current(),
				readers.name(),
				readers.revision(),
			]);

			if (next === previous) return;
			previous = next;

			for (const client of clients)
				client.enqueue(Buffer.from('data: changed\n\n'));
		} catch {
			previous = '';
		}
	}

	return {
		open() {
			let client: ReadableStreamDefaultController<Uint8Array>;

			return new ReadableStream<Uint8Array>({
				start(controller) {
					client = controller;
					clients.add(client);
					client.enqueue(Buffer.from('data: connected\n\n'));
					timer ??= setInterval(push, 800);
				},
				cancel() {
					clients.delete(client);

					if (!clients.size) {
						clearInterval(timer);
						timer = undefined;
					}
				},
			});
		},
		stop() {
			clearInterval(timer);
			clients.clear();
		},
	};
}

async function search(req: Request, readers: DashboardReaders) {
	const length = Number(req.headers.get('content-length'));

	if (!length || length > 32768)
		return text('Invalid search size.', 413);

	if (
		!req.headers.get('content-type')?.startsWith('application/json')
	)
		return text('Expected JSON.', 415);

	try {
		const { session, query } = v.parse(
			v.object({
				session: v.pipe(
					v.string(),
					v.nonEmpty(),
					v.maxLength(max_session_id),
				),
				query: v.pipe(v.string(), v.maxLength(4096)),
			}),
			await req.json(),
		);

		return json(readers.search_events(session, query));
	} catch {
		return text('Invalid search.', 400);
	}
}

function dashboard_read(readers: DashboardReaders, url: URL) {
	if (url.pathname.startsWith(observability_api_prefix))
		return observability_route(readers.observability, url);

	if (
		url.pathname === '/api/trace' ||
		url.pathname === '/api/trace/span'
	)
		return trace_route(readers, url);

	const session =
		url.searchParams.get('session') || readers.current();

	if (session.length > max_session_id)
		return text('Invalid session.', 400);

	switch (url.pathname) {
		case '/api/context':
			return json(readers.context() ?? null);
		case '/api/session':
			return json(readers.info(session) ?? null);
		case '/api/event': {
			const id = url.searchParams.get('id') ?? '';

			if (!/^\d{1,15}$/.test(id)) return text('Invalid event.', 400);
			const event = readers.event(session, Number(id));

			return event ? json(event) : text('No such event.', 404);
		}

		default:
			return text('Not found.', 404);
	}
}

export async function start_dashboard(
	readers: DashboardReaders,
	settings: {
		readonly active_theme: ThemeData;
		readonly reduce_motion: string;
	},
) {
	const access = create_access();
	const stream = revisions(readers);
	let bundle: ReturnType<typeof build_dashboard> | undefined;

	async function route(req: Request) {
		const url = new URL(req.url);

		if (req.method === 'GET') {
			if (url.pathname === '/')
				return respond(shell_html, 200, 'text/html; charset=utf-8');

			if (url.pathname === '/app.css' || url.pathname === '/app.js') {
				bundle ??= build_dashboard().catch((error) => {
					bundle = undefined;
					throw error;
				});

				const { js, css } = await bundle;

				return url.pathname === '/app.css'
					? respond(css, 200, 'text/css')
					: respond(js, 200, 'text/javascript');
			}
		}

		if (url.searchParams.has('token') || !access.admitted(req))
			return text('Unauthorized.', 401);
		const origin = req.headers.get('origin');

		if (
			origin &&
			origin !== `http://${req.headers.get('host')?.toLowerCase()}`
		)
			return text('Forbidden origin.', 403);

		if (
			req.method === 'POST' &&
			url.pathname === '/api/events/search'
		)
			return search(req, readers);

		if (req.method !== 'GET') return text('Method not allowed.', 405);

		if (url.pathname === '/api/bootstrap') {
			const data = {
				theme: settings.active_theme,
				reduced: settings.reduce_motion === 'on',
			};

			return respond(JSON.stringify(data), 200, 'application/json', {
				'set-cookie': access.cookie,
			});
		}

		if (url.pathname === '/events')
			return respond(stream.open(), 200, 'text/event-stream');

		return dashboard_read(readers, url);
	}

	const server = await listen(route);

	return {
		url: `http://127.0.0.1:${server.port}/#token=${access.token}`,
		stop() {
			stream.stop();
			server.stop();
		},
	};
}
