import { parse_observability_route } from '@svarness/presentation';
import { render } from 'svelte/server';
import { expect, test } from 'vite-plus/test';
import { report_days } from './report.ts';
import Sessions from './sessions.svelte';
import Tools from './tools.svelte';

test('the daily charts include quiet days between events and at the edges of the window', () => {
	const rows = [
		{ day: '2024-02-28', cost_usd: 0.01, turns: 1 },
		{ day: '2024-03-01', cost_usd: 3, turns: 2 },
	];

	const now = new Date(2024, 2, 2, 12).getTime();
	const week = report_days(rows, '7d', now);

	expect(week).toHaveLength(8);
	expect(week[0]).toEqual({
		day: '2024-02-24',
		cost_usd: 0,
		turns: 0,
	});
	expect(report_days(rows, 'all', now)).toEqual([
		rows[0],
		{ day: '2024-02-29', cost_usd: 0, turns: 0 },
		rows[1],
		{ day: '2024-03-02', cost_usd: 0, turns: 0 },
	]);
});

test('project links use the full workspace and keep the range; shown cost covers only returned sessions', () => {
	const workspace = '/one/repo';

	const { body } = render(Sessions, {
		props: {
			where: parse_observability_route(
				'#/observability/sessions?range=30d',
			),
			onfilter: () => {},
			data: {
				workspaces: [workspace, '/two/repo'],
				sessions: [
					{
						workspace,
						session_id: 'abc/def',
						first_at: 10,
						last_at: 20,
						turns: 2,
						tool_calls: 3,
						tool_errors: 1,
						nested_tool_calls: 5,
						nested_tool_errors: 2,
						cost_usd: 1.25,
						input_tokens: 100,
						output_tokens: 50,
					},
				],
			},
		},
	});

	const counts = body.replace(/\s+/g, ' ');
	expect(counts).toContain('1 / 3 direct');
	expect(counts).toContain('2 / 5 nested');
	expect(body).toContain('repo: /two/repo');
	expect(body).toContain('1 shown');
	expect(body).toContain('$1.25');
	expect(body).toContain('#/session/abc%2Fdef');
	expect(body).toContain(
		'#/observability/sessions?range=30d&amp;workspace=%2Fone%2Frepo',
	);
});

test('a successful codemode call can contain a failed nested read', () => {
	const call = (name: string, ms: number, errors: number) => ({
		name,
		calls: 1,
		errors,
		total_ms: ms,
		p50_ms: ms,
		p95_ms: ms,
		max_ms: ms,
	});

	const { body } = render(Tools, {
		props: {
			data: {
				tools: [call('codemode', 100, 0)],
				nested_tools: [call('read', 50, 1)],
				failures: [
					{
						ts: 1000,
						workspace: '/w',
						tool_name: 'read',
						session_id: 's',
						turn_id: 't',
						call_id: 'read-1',
						span_id: 2,
						tool_scope: 'nested',
						error_text: 'missing',
						exit_code: null,
					},
				],
			},
		},
	});

	expect(body).not.toContain('No failed calls');
	expect(body).toContain('No failed direct calls');
	expect(body).toContain('Direct error rate');
	expect(body).toContain('0 of 1 call');
	expect(body).toContain('Nested calls: 1 (1 failed)');
	expect(body).toContain(
		'Script metrics unavailable for this range.',
	);
	expect(body).toContain('>Nested<');
	expect(body).toContain('#/session/s?span=2');
	expect(body).toContain('missing');
});

test('tool totals count calls, not failure samples; each failed call links directly to its trace span', () => {
	const { body } = render(Tools, {
		props: {
			data: {
				tools: [
					{
						name: 'run_command',
						calls: 4,
						errors: 2,
						total_ms: 800,
						p50_ms: 100,
						p95_ms: 500,
						max_ms: 500,
					},
				],
				nested_tools: [
					{
						name: 'read',
						calls: 10,
						errors: 1,
						total_ms: 100,
						p50_ms: 10,
						p95_ms: 10,
						max_ms: 10,
					},
				],
				failures: [
					{
						ts: 1000,
						workspace: '/src/demo',
						tool_name: 'run_command',
						session_id: 'abc',
						turn_id: 'def',
						call_id: 'ghi',
						span_id: 17,
						tool_scope: 'direct',
						error_text: '\x1b[33mbad <input>\x1b[0m',
						exit_code: 2,
					},
				],
			},
		},
	});

	expect(body).toContain('2 of 4 calls');
	expect(body).toContain('Nested calls: 10 (1 failed)');
	expect(body).toContain('#/session/abc?span=17');
	expect(body).toContain('exit 2');
	expect(body).toContain('bad &lt;input');
	expect(body).toContain('var(--warning)');
	expect(body).not.toContain('\x1b');
});
