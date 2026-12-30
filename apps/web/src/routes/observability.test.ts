import type {
	ObservabilityRange,
	SessionsFilter,
} from '@svarness/domain';
import { empty_totals } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import { open_dashboard } from '../dashboard/test.ts';
import {
	observability_route,
	type DashboardReports,
} from './observability.ts';

function reports() {
	const asked: {
		view: string;
		range: ObservabilityRange;
		filter?: SessionsFilter;
	}[] = [];

	const given: DashboardReports = {
		overview(range) {
			asked.push({ view: 'overview', range });

			return {
				totals: empty_totals(),
				days: [],
				slowest_tools: [],
				recent_sessions: [],
			};
		},
		sessions(range, filter) {
			asked.push({ view: 'sessions', range, filter });

			return { sessions: [], workspaces: ['/w'] };
		},
		async evals(range) {
			asked.push({ view: 'evals', range });

			return [];
		},
		tools(range) {
			asked.push({ view: 'tools', range });

			return { tools: [], nested_tools: [], failures: [] };
		},
	};

	return { given, asked };
}

const now = Date.UTC(2026, 0, 10, 12);
const url = (path: string) => new URL('http://localhost' + path);

test('the route reads the range from the URL, defaulting to 7 days', async () => {
	const { given, asked } = reports();

	await observability_route(
		given,
		url('/api/observability/overview'),
		now,
	);
	await observability_route(
		given,
		url('/api/observability/overview?range=24h'),
		now,
	);

	await observability_route(
		given,
		url('/api/observability/tools?range=all'),
		now,
	);

	expect(asked.map((a) => [a.view, now - a.range.from])).toEqual([
		['overview', 7 * 86_400_000],
		['overview', 86_400_000],
		['tools', now],
	]);
	expect(asked[0].range.to).toBe(now + 1);
});

test('sessions takes a search and a workspace filter', async () => {
	const { given, asked } = reports();

	const routed = await observability_route(
		given,
		url('/api/observability/sessions?q=abc&workspace=%2Fw'),
		now,
	);

	expect(routed.status).toBe(200);
	expect(asked[0].filter).toEqual({ search: 'abc', workspace: '/w' });
	expect(await routed.json()).toEqual({
		sessions: [],
		workspaces: ['/w'],
	});
});

test('a bad range is 400', async () => {
	const { given } = reports();

	expect(
		(
			await observability_route(
				given,
				url('/api/observability/overview?range=1y'),
				now,
			)
		).status,
	).toBe(400);
});

test('the server needs the token for every observability path', async () => {
	const s = await open_dashboard({ observability: reports().given });

	for (const view of ['overview', 'sessions', 'tools', 'evals']) {
		const path = `/api/observability/${view}`;

		expect((await fetch(s.origin + path)).status).toBe(401);

		const ok = await s.get(path);

		expect(ok.status).toBe(200);
		expect(ok.headers.get('content-type')).toContain(
			'application/json',
		);
	}

	const overview = await (
		await s.get('/api/observability/overview')
	).json();

	expect(overview).toEqual({
		totals: empty_totals(),
		days: [],
		slowest_tools: [],
		recent_sessions: [],
	});
});

test('failed reads are 503 and unknown reports are 404', async () => {
	const s = await open_dashboard();
	expect((await s.get('/api/observability/overview')).status).toBe(
		503,
	);

	expect((await s.get('/api/observability/tools')).status).toBe(503);
	expect((await s.get('/api/observability/evals')).status).toBe(503);
	expect((await s.get('/api/observability/other')).status).toBe(404);
});
