import type {
	TracePrompt,
	TraceSpan,
	TraceSpanDetail,
} from '@svarness/domain';
import {
	trace_run as run,
	trace_span as span,
	trace_fixture,
} from '@svarness/domain/testing';
import {
	trace_activity,
	TraceExplorer,
} from '@svarness/presentation';
import type { Component } from 'svelte';
import { render } from 'svelte/server';
import { expect, test } from 'vite-plus/test';
import TurnChart from '../primitives/turn-chart.svelte';
import TraceDetail from './detail.svelte';
import TraceTimeline from './timeline.svelte';

const html = <Props extends object>(
	component: Component<Props>,
	props: Props,
) =>
	render(component, { props })
		.body.replace(/<!--[\s\S]*?-->/g, '')
		.replace(/\s+/g, ' ');

const prompt = {
	ordinal: 0,
	runs: [run('t1', [span(1), span(2, { failed: true })])],
};

function timeline(
	source: TracePrompt,
	failures = false,
	session?: string,
	selected?: number,
) {
	const view = new TraceExplorer(() => [source], {
		newest_first: true,
	});

	view.failures = failures;

	return html(TraceTimeline, {
		view,
		prompt: view.prompts[0],
		session,
		selected,
	});
}

function activity(...spans: TraceSpan[]) {
	return trace_activity(trace_fixture('test', run('t1', spans)));
}

test('the newest run leads the browser after a rewind without reordering terminal prompts', () => {
	const rerun = run('again', [span(5)]);
	const middle = run('middle', [span(3, { failed: true })]);

	const source = () => [
		{ ordinal: 0, runs: [...prompt.runs, rerun] },
		{ ordinal: 1, runs: [middle] },
		{ ordinal: 2, runs: [run('later', [span(4, { failed: true })])] },
	];

	const view = new TraceExplorer(source, { newest_first: true });

	expect(view.prompts.map((p) => p.ordinal)).toEqual([0, 2, 1]);
	expect(view.open(rerun)).toBe(true);
	expect(view.next_failure(2)).toBe(4);
	expect(view.next_failure(3)).toBe(2);
	const terminal = new TraceExplorer(source);
	expect(terminal.prompts.map((p) => p.ordinal)).toEqual([0, 1, 2]);
	expect(terminal.next_failure(2)).toBe(3);
});

test('bulk folds in the browser cover arrivals, allow exceptions and keep search independent', () => {
	const prompts = [prompt];

	const view = new TraceExplorer(() => prompts, {
		newest_first: true,
	});

	const terminal = new TraceExplorer(() => prompts);
	const incoming = run('new', [span(3, { failed: true })]);
	view.toggle_all();
	terminal.toggle_all();
	prompts.push({ ordinal: 1, runs: [incoming] });
	expect(terminal.open(incoming)).toBe(true);
	expect(view.open(incoming)).toBe(false);
	view.failures = true;
	expect(view.open(incoming)).toBe(true);
	view.failures = false;
	expect(view.open(incoming)).toBe(false);
	view.next_failure();
	expect(view.open(incoming)).toBe(true);
	view.set_open(incoming, false);
	view.toggle_all();
	const next = run('next', [span(4)]);
	prompts.push(
		{ ordinal: 2, runs: [next] },
		{ ordinal: 3, runs: [run('last', [span(5)])] },
	);
	expect(view.open(next)).toBe(true);
	expect(view.open(incoming)).toBe(true);
});

test('duration sort keeps child calls under their script and filters can show a child alone', () => {
	const calls = [
		span(1, { name: 'codemode' }),
		span(2, { parent_id: 1, name: 'nested', duration_ms: 45 }),
		span(3, { duration_ms: 48 }),
	];

	const view = new TraceExplorer(() => [
		{ ordinal: 0, runs: [run('tools', calls)] },
	]);

	view.order = 'duration';
	const ids = () => view.prompts[0].runs[0].spans.map((s) => s.id);
	expect(ids()).toEqual([1, 2, 3]);
	view.query = 'nested';
	expect(ids()).toEqual([2]);
});

test('recorded child sessions link from the launching span, not from other calls', () => {
	const out = timeline({
		ordinal: 0,
		runs: [
			run('a', [span(1, { child_sessions: ['a/b', 'c'] }), span(2)]),
		],
	});

	expect(out).toMatch(
		/tool1<.*Sessions started by tool1.*href="#\/session\/a%2Fb".*href="#\/session\/c".*tool2</,
	);
	expect(out).not.toContain('Sessions started by tool2');
});

test('trace totals count completed direct calls while retaining nested and open spans', () => {
	const { tools, turns, stats } = activity(
		span(1, { name: 'codemode', ended_at: 1400, duration_ms: 300 }),
		span(2, { parent_id: 1, failed: true }),
		span(3, { ended_at: null, duration_ms: null }),
	);

	expect(tools).toHaveLength(3);
	expect(turns[0].tool_ms).toBe(300);
	expect(stats).toContainEqual(
		expect.objectContaining({
			label: 'Direct tool calls',
			value: 1,
			detail: '0 failed',
		}),
	);
});

test('elapsed chart separates parallel work from gaps and keeps completed call totals', () => {
	const { turns } = activity(
		span(1, { ended_at: 1300, duration_ms: 200 }),
		span(2),
		span(3, { kind: 'request', started_at: 1275, duration_ms: 75 }),
		span(4, { kind: 'check', interrupted: true }),
	);

	expect(turns[0]).toMatchObject({
		elapsed_ms: 350,
		tool_ms: 250,
		model_ms: 75,
		tool_elapsed_ms: 175,
		model_elapsed_ms: 50,
		check_elapsed_ms: 50,
		overlap_ms: 25,
		unattributed_ms: 50,
	});
	const out = html(TurnChart, { turns });
	expect(out).toContain('Turn 1: Interrupted, 350ms elapsed');
	expect(out).toContain('Overlap: 25ms • Unattributed: 50ms');
});

test('an unmatched start has no measured duration and does not prove interruption', () => {
	const open = span(1, { ended_at: null, duration_ms: null });
	const out = html(TurnChart, { turns: activity(open).turns });
	expect(out).toContain('No end event, 0ms elapsed');
	expect(out).not.toMatch(/Interrupted|NaN|Infinity/);
	expect(
		timeline({ ordinal: 0, runs: [run('a', [open])] }),
	).toContain('No end event');
});

test('filtering preserves the full time axis and interruption of a hidden span', () => {
	const out = timeline(
		{
			ordinal: 0,
			runs: [
				run('a', [
					span(1, { failed: true }),
					span(2, { kind: 'request', interrupted: true }),
					span(3, { kind: 'check' }),
				]),
			],
		},
		true,
	);

	expect(out).toContain('Interrupted');
	expect(out).toContain('150ms elapsed');
	expect(out).toContain('125ms');
	expect(out).not.toContain('tool2');
});

test('a failed span is marked and every span links to itself in the address', () => {
	const out = timeline(prompt, false, 'abc', 2);

	expect(out).toContain('href="#/session/abc?span=1"');
	expect(out).toContain('href="#/session/abc?span=2"');
	expect(out).toMatch(/class="trace-span tool failed selected"/);
	expect(out).toContain('✗ tool2');
	expect(out).not.toContain('✗ tool1');
});

test('failures only hides spans that did not fail', () => {
	const out = timeline(prompt, true);

	expect(out).toContain('tool2');
	expect(out).not.toContain('tool1<');
	expect(out).toContain('href="#/session?span=2"');
});

test('a prompt run again after a rewind says so', () => {
	const out = timeline({
		ordinal: 3,
		runs: [run('a', [span(1)]), run('b', [span(5)])],
	});

	expect(out).not.toContain('tool1<');
	expect(out).toContain('tool5');

	expect(out).toContain('Prompt 4');
	expect(out).toContain('Run again after a rewind');
});

test('a check span is drawn like a tool, red when it failed, and a reverted run says how', () => {
	const out = timeline({
		ordinal: 0,
		runs: [
			run(
				'a',
				[
					span(1),
					span(2, { kind: 'check', name: 'check', failed: true }),
				],
				'undo',
			),
			run('b', [span(5)], 'rewind'),
		],
	});

	expect(out).toMatch(/class="trace-span check failed"/);
	expect(out).toContain('✗ check');
	expect(out).toContain('Changes undone');
	expect(out).toContain('Rewound. Run again after a rewind');
});

test('a check span shows its command and exit code', () => {
	const detail: TraceSpanDetail = {
		...span(1, {
			kind: 'check',
			name: 'check',
			failed: true,
			exit_code: 1,
			error_text: 'boom',
		}),
		turn_id: 't',
		turn_ordinal: 0,
		call_id: null,
		arguments: 'pnpm test',
		output: 'boom',
		stop_reason: null,
		truncated: false,
	};

	const out = html(TraceDetail, { span: detail });

	expect(out).toContain('check command');
	expect(out).toContain('Command');
	expect(out).toContain('pnpm test');
	expect(out).toContain('Exit code');
});

test('a span shows its error, arguments, exit code, tokens, cost and output', () => {
	const detail: TraceSpanDetail = {
		...span(1, {
			name: 'run_command',
			failed: true,
			error_text: '\x1b[31mExit code 2.\x1b[0m',
			exit_code: 2,
			input_tokens: 1200,
			output_tokens: 30,
			cache_read_tokens: 0,
			cost_usd: 0.02,
		}),
		turn_id: 't',
		turn_ordinal: 0,
		call_id: 'c',
		arguments: '{"command":"<b>x</b>","timeout_seconds":30}',
		output: 'Exit code 2.\n\x1b[1;32mfull output\x1b[0m',
		stop_reason: null,
		truncated: true,
	};

	const out = html(TraceDetail, { span: detail });

	expect(out).toContain('✗ run_command');
	expect(out).toContain('Exit code');
	expect(out).toContain(
		'aria-label="1.2k input tokens, 30 output tokens"',
	);
	expect(out).toContain('$0.02');
	expect(out).toContain('full output');
	expect(out).toContain('var(--danger)');
	expect(out).toContain('var(--success)');
	expect(out).not.toContain('\x1b');
	expect(out).toContain(
		'<span class="tok-string">"&lt;b>x&lt;/b>"</span>',
	);
	expect(out).toContain('<span class="tok-number">30</span>');
	expect(out).toContain('cut this record');
});
