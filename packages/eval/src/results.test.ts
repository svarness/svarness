import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import {
	compare,
	comparison_text,
	results_schema,
	summarize_runs,
	summary_table,
	type Results,
	type RunRecord,
} from './results.ts';

function run(
	model: string,
	passes: boolean[],
	extra: Partial<RunRecord> = {},
): RunRecord {
	return {
		case: 'c',
		attempt: 1,
		model,
		checks: passes.map((passed, i) => ({
			name: `check ${i}`,
			passed,
			exit_code: passed ? 0 : 1,
		})),
		passed: passes.every(Boolean),
		rounds: 2,
		input_tokens: 100,
		output_tokens: 10,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		cost_usd: 0.5,
		duration_ms: 1000,
		...extra,
	};
}

const file = (runs: RunRecord[]): Results => ({
	version: 1,
	started_at: '2026-01-01T00:00:00.000Z',
	attempts: 1,
	models: [...new Set(runs.map((r) => r.model))],
	runs,
});

test('all-pass counts runs; the check rate pools every check', () => {
	const [summary] = summarize_runs([
		run('a/m', [true, true]),
		run('a/m', [true, false, false], {
			input_tokens: 300,
			cost_usd: 1.5,
			error: 'boom',
		}),
	]);

	expect(summary.runs).toBe(2);
	expect(summary.errors).toBe(1);
	expect(summary.all_pass_rate).toBe(0.5);
	expect(summary.check_pass_rate).toBeCloseTo(0.6);
	expect(summary.mean_input_tokens).toBe(200);
	expect(summary.mean_cost_usd).toBe(1);
	expect(summary.cost_per_pass_usd).toBe(2);
});

test('the lowest cost suggestion excludes errors and missed tasks, not just expensive runs', () => {
	const rows = [
		run('fast', [true]),
		run('costly', [true], { cost_usd: 1 }),
		run('miss', [false], { cost_usd: 0.01 }),
		run('broken', [true], { cost_usd: 0.02, error: 'timeout' }),
	];

	const table = summary_table(summarize_runs(rows));
	expect(table).toContain('every attempt: fast ($0.5000/pass)');
	expect(summarize_runs(rows)[2].cost_per_pass_usd).toBeUndefined();

	const unknown = run('unknown', [true], { cost_usd: 0 });
	expect(summary_table(summarize_runs([...rows, unknown]))).toContain(
		'Cannot rank',
	);
});

test('models are summarized separately, in order', () => {
	const rows = summarize_runs([
		run('b/m', [true]),
		run('a/m', [false]),
		run('b/m', [true]),
	]);

	expect(rows.map((row) => [row.model, row.runs])).toEqual([
		['b/m', 2],
		['a/m', 1],
	]);
	expect(summary_table(rows)).toContain('b/m');
});

test('adopt when no model got worse, reject when one did', () => {
	const baseline = file([
		run('a/m', [true, false]),
		run('b/m', [true, true]),
	]);

	const same = compare(baseline, baseline);

	expect(same.none_worse).toBe(true);
	expect(same.all_better).toBe(false);

	const helps = compare(
		baseline,
		file([run('a/m', [true, true]), run('b/m', [true, true])]),
	);

	expect(helps.none_worse).toBe(true);
	expect(helps.models.map((m) => m.change)).toEqual([
		'better',
		'same',
	]);

	const hurts = compare(
		baseline,
		file([run('a/m', [true, true]), run('b/m', [true, false])]),
	);

	expect(hurts.none_worse).toBe(false);
	expect(comparison_text(hurts)).toContain('Do not adopt');
});

test('equal scores show what the extra workflow cost instead of advising adoption', () => {
	const before = file([run('a/m', [true])]);
	const after = file([run('a/m', [true], { cost_usd: 0.84 })]);
	expect(comparison_text(compare(before, after))).toContain(
		'Cost per pass rose 68%',
	);
	expect(comparison_text(compare(after, before))).toContain(
		'Cost per pass fell 40%',
	);
});

test('the check rate breaks a tie in whole-task passes', () => {
	const result = compare(
		file([run('a/m', [true, false])]),
		file([run('a/m', [false, false])]),
	);

	expect(result.models[0].change).toBe('worse');
});

test('a model in one file only is reported, not compared', () => {
	const result = compare(
		file([run('a/m', [true])]),
		file([run('b/m', [true])]),
	);

	expect(result.models).toEqual([]);
	expect(result.unmatched).toEqual(['a/m', 'b/m']);
	expect(result.none_worse).toBe(false);
});

test('pass@k and pass^k aggregate attempts per case and appear in the summary table', () => {
	const [summary] = summarize_runs([
		run('a/m', [true], { case: 'flaky', attempt: 1 }),
		run('a/m', [false], { case: 'flaky', attempt: 2 }),
		run('a/m', [false], { case: 'flaky', attempt: 3 }),
		run('a/m', [true], { case: 'solid', attempt: 1 }),
		run('a/m', [true], { case: 'solid', attempt: 2 }),
		run('a/m', [true], { case: 'solid', attempt: 3 }),
		run('a/m', [false], { case: 'hard', attempt: 1 }),
		run('a/m', [false], { case: 'hard', attempt: 2 }),
		run('a/m', [false], { case: 'hard', attempt: 3 }),
	]);

	expect(summary.all_pass_rate).toBeCloseTo(4 / 9);
	expect(summary.pass_at_k).toBeCloseTo(2 / 3);
	expect(summary.pass_pow_k).toBeCloseTo(1 / 3);

	const formatted = summary_table([summary]);
	expect(formatted).toContain('pass@k');
	expect(formatted).toContain('pass^k');
	expect(formatted).toContain('44%');
	expect(formatted).toContain('67%');
	expect(formatted).toContain('33%');
});

test('a results file parses back', () => {
	const results = file([run('a/m', [true], { error: 'x' })]);

	expect(
		v.parse(results_schema, JSON.parse(JSON.stringify(results))),
	).toEqual(results);
});
