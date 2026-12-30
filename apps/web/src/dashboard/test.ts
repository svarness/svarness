import { themes } from '@svarness/presentation';
import { onTestFinished } from 'vite-plus/test';
import { start_dashboard, type DashboardReaders } from './server.ts';

function unavailable(): never {
	throw new Error('database is locked');
}

export async function open_dashboard(
	readers: Partial<DashboardReaders> = {},
) {
	const server = await start_dashboard(
		{
			current: () => 'current',
			name: () => '',
			revision: () => 0,
			observability: {
				overview: unavailable,
				sessions: unavailable,
				tools: unavailable,
				evals: unavailable,
			},
			trace: unavailable,
			trace_span: unavailable,
			event: () => undefined,
			search_events: () => [],
			info: () => undefined,
			context: () => undefined,
			...readers,
		},
		{ active_theme: themes[0], reduce_motion: 'off' },
	);

	onTestFinished(() => server.stop());

	const { origin, hash, port } = new URL(server.url);
	const token = hash.slice('#token='.length);

	const bootstrap = await fetch(origin + '/api/bootstrap', {
		headers: { 'x-svarness-token': token },
	});

	const cookie = bootstrap.headers.get('set-cookie')!.split(';')[0];

	return {
		origin,
		port,
		token,
		bootstrap,
		cookie,
		get: (path: string, credentials = cookie) =>
			fetch(origin + path, { headers: { cookie: credentials } }),
	};
}
