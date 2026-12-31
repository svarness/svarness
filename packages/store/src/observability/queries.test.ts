import { empty_totals } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import {
	model_history_text,
	open_observability,
	open_observability_database,
	percentile,
	type ModelHistory,
} from './index.ts';
import {
	request_event,
	tool,
	tool_end,
	tool_start,
} from './test/tool.ts';

const hour = 3_600_000;
const day = 24 * hour;
const base = Date.UTC(2026, 0, 10, 12);
const everything = { from: 0, to: base + 10 * day };

const open = () =>
	open_observability(open_observability_database(':memory:'), {
		redact: (text) => text,
	});

const request = (end: number, duration: number, cost_usd: number) =>
	request_event(end - duration, end, {
		input_tokens: 100,
		output_tokens: 10,
		cache_read_tokens: 5,
		cache_write_tokens: 7,
		cost_usd,
	});

function seeded() {
	const store = open();
	const a = { workspace: '/w1', session_id: 'aaa' };
	const b = { workspace: '/w2', session_id: 'bbb' };

	store.record(a, 0, request(base, 1000, 0.5));
	store.record(a, 0, tool('read', base + 10, 100));
	store.record(a, 0, tool('read', base + 20, 300));
	store.record(
		a,
		0,
		tool(
			'run_command',
			base + 30,
			5000,
			'Exit code 1.\nboom',
			undefined,
			1,
		),
	);
	store.end_turn();
	store.record(a, 1, request(base + day, 3000, 0.25));
	store.record(a, 1, tool('read', base + day + 10, 900));
	store.end_turn();
	store.record(b, 0, request(base + 2 * day, 2000, 1));
	store.record(b, 0, tool('grep', base + 2 * day + 10, 50));
	store.end_turn();

	return store;
}

test('percentile uses the nearest rank and is 0 for none', () => {
	expect(percentile([], 0.5)).toBe(0);
	expect(percentile([5], 0.95)).toBe(5);
	expect(percentile([1, 2, 3, 4], 0.5)).toBe(2);
	expect(percentile([1, 2, 3, 4], 0.95)).toBe(4);
	expect(
		percentile(
			Array.from({ length: 100 }, (_, i) => i + 1),
			0.95,
		),
	).toBe(95);
});

test('overview totals, error rate and latency percentiles ignore side requests', () => {
	const store = seeded();
	store.record_side('/w1', 'aaa', 'naming', {
		provider: 'side-p',
		model: 'side-m',
		started_at: base + 100,
		ended_at: base + 200,
		input_tokens: 999,
		output_tokens: 999,
		cache_read_tokens: 999,
		cache_write_tokens: 999,
		cost_usd: 9.99,
	});
	store.record_side('/w3', 'side-only', 'classifier', {
		provider: 'side-p',
		model: 'side-m',
		started_at: base + 100,
		ended_at: base + 200,
		input_tokens: 50,
		output_tokens: 5,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		cost_usd: 0.5,
	});

	const { totals, latency } = store.overview(everything);

	expect(totals).toMatchObject({
		sessions: 2,
		turns: 3,
		requests: 3,
		tool_calls: 5,
		tool_errors: 1,
		error_rate: 0.2,
		input_tokens: 300,
		output_tokens: 30,
		cache_read_tokens: 15,
		cache_write_tokens: 21,
	});
	expect(totals.cost_usd).toBeCloseTo(1.75);
	expect(latency).toEqual({ p50_ms: 2000, p95_ms: 3000 });
	expect(store.sessions(everything).workspaces).toEqual([
		'/w1',
		'/w2',
	]);
});

test('direct and nested calls to the same tool keep separate errors, timing and span links after pruning', () => {
	using db = open_observability_database(':memory:');

	const store = open_observability(db, {
		redact: (s) => s,
		now: () => base,
		events: 3,
	});

	const where = { workspace: '/w', session_id: 's' };
	const script = 'codemode-' + (base + 20);
	store.record(where, 0, {
		type: 'tool_start',
		name: 'codemode',
		call_id: script,
	});
	store.record(where, 0, {
		type: 'tool_start',
		name: 'read',
		call_id: 'read-' + (base + 10),
		parent_call_id: script,
	});
	store.record(where, 0, tool('read', base + 10, 5, 'failed'));
	store.record(where, 0, tool('codemode', base + 20, 20));
	store.record(where, 0, tool('read', base + 30, 10));
	store.end_turn();
	const range = { from: base + 1, to: base + 11 };
	expect(store.summary(range).totals).toMatchObject({
		turns: 0,
		tool_calls: 0,
		nested_tool_calls: 1,
		nested_tool_errors: 1,
	});
	const result = store.tools(everything);
	expect(result.tools).toMatchObject([
		{ name: 'codemode', calls: 1, total_ms: 20 },
		{ name: 'read', calls: 1, errors: 0, total_ms: 10 },
	]);
	expect(result.nested_tools).toMatchObject([
		{ name: 'read', calls: 1, errors: 1, total_ms: 5 },
	]);
	expect(result.failures).toMatchObject([
		{ tool_scope: 'nested', span_id: 2 },
	]);
	expect(store.prune()).toBe(2);
	expect(store.tools(everything).failures).toMatchObject([
		{ tool_scope: 'nested', span_id: 3 },
	]);
	expect(store.sessions(everything).sessions).toMatchObject([
		{
			tool_calls: 2,
			tool_errors: 0,
			nested_tool_calls: 1,
			nested_tool_errors: 1,
		},
	]);
	expect(store.trace('s').prompts[0].runs[0]).toMatchObject({
		tools: 2,
		nested_tools: 1,
	});
	expect(
		db
			.prepare(
				'SELECT tools, tool_errors, nested_tool_calls, nested_tool_errors FROM turn_spans',
			)
			.values(),
	).toEqual([[2, 0, 1, 1]]);
});

test('Code Mode totals use only measured completions in the range', () => {
	using db = open_observability_database(':memory:');

	const store = open_observability(db, {
		redact: (s) => s,
		now: () => base,
	});

	const where = { workspace: '/w', session_id: 's' };
	const name = 'codemode';

	const cold = {
		calls: 3,
		failures: 2,
		queueMs: 0,
		startupMs: 15,
		elapsedMs: 25,
		toolMs: 7,
		reused: false,
		inputBytes: 480,
		outputBytes: 30,
	};

	const warm = {
		...cold,
		reused: true,
		startupMs: 0,
		queueMs: 4,
		inputBytes: 16,
		outputBytes: 0,
	};

	store.record(where, 0, tool(name, base, 10));
	store.record(
		where,
		0,
		tool_end({
			name,
			call_id: 'cold',
			started_at: base - 24,
			ended_at: base + 1,
			metrics: cold,
		}),
	);
	store.record(
		where,
		0,
		tool_end({
			name,
			call_id: 'warm',
			started_at: base - 23,
			ended_at: base + 2,
			metrics: warm,
			is_error: true,
		}),
	);
	store.record(where, 0, tool_start('aborted', name));
	store.end_turn();

	expect(
		store.tools({ from: base, to: base + 1 }).scripts,
	).toBeUndefined();
	expect(
		store.tools({ from: base + 1, to: base + 2 }).scripts,
	).toMatchObject({ runs: 1, queue_ms: 0, reused: 0 });
	const report = store.tools(everything);
	expect(report.tools).toMatchObject([{ name, calls: 3, errors: 1 }]);
	expect(report.scripts).toEqual({
		runs: 2,
		succeeded_with_failures: 1,
		queue_ms: 4,
		startup_ms: 15,
		reused: 1,
		input_bytes: 496,
		output_bytes: 30,
	});
});

test('session totals distinguish the same ID in different workspaces', () => {
	const store = open();

	for (const workspace of ['/one', '/two']) {
		store.record(
			{ workspace, session_id: 'same' },
			0,
			request(base, 100, 0.5),
		);
		store.end_turn();
	}

	expect(store.overview(everything).totals.sessions).toBe(2);
	expect(store.sessions(everything).sessions).toHaveLength(2);
});

test('overview buckets cost and turns per day, in the range offset', () => {
	const store = seeded();

	expect(store.overview(everything).days).toEqual([
		{ day: '2026-01-10', cost_usd: 0.5, turns: 1 },
		{ day: '2026-01-11', cost_usd: 0.25, turns: 1 },
		{ day: '2026-01-12', cost_usd: 1, turns: 1 },
	]);

	const shifted = store.overview({
		...everything,
		offset_ms: 13 * hour,
	});

	expect(shifted.days.map((d) => d.day)).toEqual([
		'2026-01-11',
		'2026-01-12',
		'2026-01-13',
	]);
});

test('a turn across midnight counts only when its last tool ends', () => {
	const store = open();
	const where = { workspace: '/w', session_id: 's' };
	const midnight = base + 12 * hour;
	store.record(where, 0, request(midnight - 100, 1000, 0.5));
	store.record(where, 0, tool('read', midnight, 100));
	store.end_turn();

	for (const [range, turns] of [
		[{ from: base, to: midnight }, 0],
		[{ from: midnight, to: base + day }, 1],
	] as const) {
		const report = store.overview(range);
		expect(report.totals.turns).toBe(turns);
		expect(report.days).toMatchObject([{ turns }]);
		expect(report.recent_sessions).toMatchObject([{ turns }]);
		expect(store.sessions(range).sessions).toMatchObject([{ turns }]);
	}

	expect(store.overview(everything).days).toEqual([
		{ day: '2026-01-10', cost_usd: 0.5, turns: 0 },
		{ day: '2026-01-11', cost_usd: 0, turns: 1 },
	]);
});

test('overview lists the tools that took longest in total and recent sessions first', () => {
	const { slowest_tools, recent_sessions } =
		seeded().overview(everything);

	expect(slowest_tools.map((t) => t.name)).toEqual([
		'run_command',
		'read',
		'grep',
	]);
	expect(recent_sessions.map((s) => s.session_id)).toEqual([
		'bbb',
		'aaa',
	]);
});

test('the range limits every view', () => {
	const store = seeded();
	const second_day = { from: base + day, to: base + 2 * day };

	expect(store.overview(second_day).totals).toMatchObject({
		turns: 1,
		tool_calls: 1,
		sessions: 1,
	});
	expect(
		store.sessions(second_day).sessions.map((s) => s.session_id),
	).toEqual(['aaa']);
	expect(store.tools(second_day).tools.map((t) => t.name)).toEqual([
		'read',
	]);
	expect(store.tools(second_day).failures).toEqual([]);
	expect(
		store.overview({ from: base, to: base }).totals.requests,
	).toBe(0);
});

test('tools: calls, errors, percentiles, max and total time', () => {
	const { tools } = seeded().tools(everything);

	expect(tools[0]).toEqual({
		name: 'run_command',
		calls: 1,
		errors: 1,
		p50_ms: 5000,
		p95_ms: 5000,
		max_ms: 5000,
		total_ms: 5000,
	});

	expect(tools.find((t) => t.name === 'read')).toEqual({
		name: 'read',
		calls: 3,
		errors: 0,
		p50_ms: 300,
		p95_ms: 900,
		max_ms: 900,
		total_ms: 1300,
	});
});

test('failures carry the error text and what links to the span', () => {
	const { failures } = seeded().tools(everything);

	expect(failures).toHaveLength(1);
	expect(failures[0]).toMatchObject({
		tool_name: 'run_command',
		error_text: 'Exit code 1.\nboom',
		exit_code: 1,
		workspace: '/w1',
		session_id: 'aaa',
		call_id: `run_command-${base + 30}`,
		ts: base + 30,
	});
	expect(failures[0].turn_id).toMatch(/^[0-9a-f-]{36}$/);
});

test('a failure names the span it has in the session trace', () => {
	const store = seeded();
	const [failure] = store.tools(everything).failures;

	const span = store
		.trace(failure.session_id)
		.prompts.flatMap((p) => p.runs.flatMap((r) => r.spans))
		.find((s) => s.id === failure.span_id);

	expect(span?.failed).toBe(true);
	expect(span?.name).toBe('run_command');
});

test('sessions: counts per session, workspace filter and limit', () => {
	const store = seeded();
	const { sessions, workspaces } = store.sessions(everything);
	const a = sessions.find((s) => s.session_id === 'aaa')!;

	expect(a).toMatchObject({
		workspace: '/w1',
		turns: 2,
		tool_calls: 4,
		tool_errors: 1,
		input_tokens: 200,
		output_tokens: 20,
	});
	expect(a.cost_usd).toBeCloseTo(0.75);
	expect(workspaces).toEqual(['/w1', '/w2']);

	const only = (filter: Parameters<typeof store.sessions>[1]) =>
		store
			.sessions(everything, filter)
			.sessions.map((s) => s.session_id);

	expect(only({ workspace: '/w1' })).toEqual(['aaa']);
	expect(only({ limit: 1 })).toEqual(['bbb']);
});

test('workspace history counts checked and reverted runs, not requests or successful tools', () => {
	const store = open();
	const where = { workspace: '/w', session_id: 's' };
	const ask = request(base, 100, 0.25);
	store.record(where, 0, ask);
	store.record(where, 0, {
		...ask,
		response_model: 'snapshot',
		ended_at: base + 50,
	});
	store.end_turn();

	const check = {
		type: 'check',
		command: 'private command',
		output: 'private output',
		started_at: base + day,
		ended_at: base + day + 50,
	} as const;

	store.record_outcome(where, 0, {
		...check,
		status: 'passed',
		exit_code: 0,
	});
	store.record_outcome(where, 0, {
		type: 'revert',
		kind: 'rewind',
		files: false,
		reverted: 0,
		stale: 0,
		failed: 0,
	});
	store.record(where, 0, ask);
	store.record_outcome(where, 0, {
		...check,
		status: 'failed',
		exit_code: 1,
	});
	store.record(where, 1, ask);
	store.record_outcome(where, 1, {
		...check,
		status: 'aborted',
		exit_code: null,
	});
	store.record(where, 2, ask);
	store.record(where, 2, tool('run_command', base + 50, 40));
	store.end_turn();

	expect(store.model_history('/w')).toEqual([
		{
			provider: 'p',
			model: 'm',
			turns: 4,
			passed: 1,
			failed: 1,
			reverted: 1,
			cost_usd: 1.25,
			duration_ms: 500,
		},
	]);
});

test('history excludes evals, other workspaces, mixed or unidentified requests and pruned runs', () => {
	const db = open_observability_database(':memory:');
	let now = base - 1;

	const store = open_observability(db, {
		redact: (text) =>
			now >= base ? text.replace('secret', '[masked]') : text,
		now: () => now,
		days: 1,
	});

	const where = { workspace: '/w', session_id: 's' };
	const ask = request(base, 10, 1);
	store.record({ ...where, workspace: '/other' }, 0, ask);
	store.record({ ...where, session_id: 'eval' }, 0, ask);
	store.label_eval_run({
		session_id: 'eval',
		eval_run_id: 'e',
		suite: 'suite',
		case_name: 'case',
		attempt: 1,
		model: 'p/m',
	});
	const { provider: _, ...unnamed } = ask;

	for (const [i, other] of [
		{ ...ask, provider: 'other' },
		{ ...ask, model: 'other' },
		unnamed,
	].entries()) {
		store.record(where, i, other);
		store.record(where, i, ask);
	}

	store.record(where, 3, { ...ask, model: 'secret' });
	store.end_turn();
	now = base + day;
	store.prune();
	expect(store.model_history('/other')).toMatchObject([{ turns: 1 }]);
	expect(store.model_history('/w')).toEqual([]);
	db.exec(
		'DELETE FROM events WHERE turn_ordinal = 1 AND sequence = 0',
	);
	expect(store.model_history('/w')).toEqual([]);
});

const history: ModelHistory = {
	provider: 'p',
	model: 'a',
	turns: 10,
	passed: 4,
	failed: 1,
	reverted: 0,
	cost_usd: 0.5,
	duration_ms: 1500,
};

test('model advice compares finished checks, with counts and totals for context', () => {
	const advice = model_history_text([
		{ ...history, model: 'b', passed: 6, failed: 4, reverted: 1 },
		history,
	]);

	expect(advice).toContain('p/a had the highest check pass rate');
	expect(advice).toContain(
		'p/a: 10 turns; checks: 4 passed, 1 failed; 0 reverted; $0.50, 1.5s total',
	);
	expect(advice).toContain(
		'p/b: 10 turns; checks: 6 passed, 4 failed; 1 reverted',
	);
});

test('no leader from unchecked turns, one model or a tie', () => {
	const other = { ...history, model: 'b' };

	for (const rows of [
		[],
		[history],
		[history, other],
		[history, { ...other, passed: 0, failed: 0, turns: 500 }],
	])
		expect(model_history_text(rows)).toContain('No clear leader');
});

test('an empty database gives zeros and empty lists', () => {
	const store = open();

	expect(store.overview(everything)).toEqual({
		totals: empty_totals(),
		latency: undefined,
		days: [],
		slowest_tools: [],
		recent_sessions: [],
	});
	expect(store.sessions(everything)).toEqual({
		sessions: [],
		workspaces: [],
	});
	expect(store.tools(everything)).toEqual({
		tools: [],
		nested_tools: [],
		failures: [],
	});
});

test('several events on one day make one bucket', () => {
	const store = open();
	const w = { workspace: '/w', session_id: 's' };

	store.record(w, 0, request(base, 10, 1));
	store.record(w, 0, request(base + 5 * hour, 10, 2));
	store.end_turn();

	expect(store.overview(everything).days).toEqual([
		{ day: '2026-01-10', cost_usd: 3, turns: 1 },
	]);
});
