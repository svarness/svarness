import { readFile } from 'node:fs/promises';
import * as v from 'valibot';
import { role_schema } from './strategy/schema.ts';

const eval_fingerprint = v.object({
	name: v.string(),
	sha256: v.string(),
});

const usage_fields = {
	model: v.string(),
	rounds: v.number(),
	input_tokens: v.number(),
	output_tokens: v.number(),
	cache_read_tokens: v.number(),
	cache_write_tokens: v.number(),
	cost_usd: v.number(),
	duration_ms: v.number(),
};

const step_record = v.object({ ...usage_fields, role: role_schema });

const check_result = v.object({
	name: v.string(),
	passed: v.boolean(),
	exit_code: v.nullable(v.number()),
});

const run_record = v.object({
	case: v.string(),
	attempt: v.number(),
	...usage_fields,
	steps: v.optional(v.array(step_record)),
	session_id: v.optional(v.string()),
	checks: v.array(check_result),
	passed: v.boolean(),
	error: v.optional(v.string()),
});

export const results_schema = v.object({
	version: v.literal(1),
	started_at: v.string(),
	skill: v.optional(eval_fingerprint),
	strategies: v.optional(
		v.array(
			v.object({
				...eval_fingerprint.entries,
				skill: v.optional(eval_fingerprint),
			}),
		),
	),
	thinking: v.optional(v.string()),
	suite_hash: v.optional(v.string()),
	attempts: v.number(),
	models: v.array(v.string()),
	runs: v.array(run_record),
});

export type CheckOutcome = v.InferOutput<typeof check_result>;

export type RunRecord = v.InferOutput<typeof run_record>;

export type Results = v.InferOutput<typeof results_schema>;

export async function read_results(path: string): Promise<Results> {
	return v.parse(
		results_schema,
		JSON.parse(await readFile(path, 'utf8')),
	);
}

export type ModelSummary = {
	model: string;
	runs: number;
	passes: number;
	cost_usd: number;
	errors: number;
	all_pass_rate: number;
	pass_at_k: number;
	pass_pow_k: number;
	check_pass_rate: number;
	mean_rounds: number;
	mean_input_tokens: number;
	mean_output_tokens: number;
	mean_cache_read_tokens: number;
	mean_cost_usd: number;
	cost_per_pass_usd?: number;
	mean_duration_ms: number;
};

const mean = (values: readonly number[]) =>
	values.length
		? values.reduce((sum, value) => sum + value, 0) / values.length
		: 0;

function summarize_model(
	model: string,
	runs: readonly RunRecord[],
): ModelSummary {
	const checks = runs.flatMap((run) => run.checks);
	const passes = runs.filter((run) => run.passed).length;
	const cost = runs.reduce((sum, run) => sum + run.cost_usd, 0);
	const by_case = [...Map.groupBy(runs, (run) => run.case).values()];

	return {
		model,
		runs: runs.length,
		passes,
		cost_usd: cost,
		errors: runs.filter((run) => run.error !== undefined).length,
		all_pass_rate: passes / runs.length,
		pass_at_k: mean(
			by_case.map((group) => Number(group.some((run) => run.passed))),
		),
		pass_pow_k: mean(
			by_case.map((group) =>
				Number(group.every((run) => run.passed)),
			),
		),
		check_pass_rate: mean(checks.map((c) => Number(c.passed))),
		mean_rounds: mean(runs.map((run) => run.rounds)),
		mean_input_tokens: mean(runs.map((run) => run.input_tokens)),
		mean_output_tokens: mean(runs.map((run) => run.output_tokens)),
		mean_cache_read_tokens: mean(
			runs.map((run) => run.cache_read_tokens),
		),
		mean_cost_usd: cost / runs.length,
		...(passes > 0 &&
			runs.every(
				(run) =>
					run.cost_usd > 0 &&
					!run.steps?.some((step) => step.cost_usd <= 0),
			) && {
				cost_per_pass_usd: cost / passes,
			}),
		mean_duration_ms: mean(runs.map((run) => run.duration_ms)),
	};
}

export function summarize_runs(
	runs: readonly RunRecord[],
): ModelSummary[] {
	const by_model = Map.groupBy(runs, (run) => run.model);

	return [...by_model].map(([model, group]) =>
		summarize_model(model, group),
	);
}

export type ModelChange = 'better' | 'same' | 'worse';

export type ModelComparison = {
	model: string;
	baseline: ModelSummary;
	candidate: ModelSummary;
	change: ModelChange;
};

export type Comparison = {
	models: ModelComparison[];
	unmatched: string[];
	none_worse: boolean;
	all_better: boolean;
};

function change_of(
	baseline: ModelSummary,
	candidate: ModelSummary,
): ModelChange {
	const steps = [
		candidate.all_pass_rate - baseline.all_pass_rate,
		candidate.check_pass_rate - baseline.check_pass_rate,
	];

	const decisive = steps.find((step) => Math.abs(step) > 1e-9) ?? 0;

	if (decisive > 0) return 'better';

	return decisive < 0 ? 'worse' : 'same';
}

export function compare(
	baseline: Results,
	candidate: Results,
): Comparison {
	const before = summarize_runs(baseline.runs);
	const after = summarize_runs(candidate.runs);
	const models: ModelComparison[] = [];

	for (const base of before) {
		const next = after.find((item) => item.model === base.model);

		if (next)
			models.push({
				model: base.model,
				baseline: base,
				candidate: next,
				change: change_of(base, next),
			});
	}

	const names = new Set(models.map((item) => item.model));

	const unmatched = [...before, ...after].flatMap((item) =>
		names.has(item.model) ? [] : [item.model],
	);

	return {
		models,
		unmatched: [...new Set(unmatched)],
		none_worse:
			models.length > 0 &&
			models.every((item) => item.change !== 'worse'),
		all_better:
			models.length > 0 &&
			models.every((item) => item.change === 'better'),
	};
}

const percent = (value: number) => `${(value * 100).toFixed(0)}%`;
const whole = (value: number) => Math.round(value).toString();
const dollars = (value: number) => `$${value.toFixed(4)}`;
const arrow = (from: string, to: string) => `${from} -> ${to}`;

function table(rows: readonly (readonly string[])[]) {
	const widths = rows[0].map((_, i) =>
		Math.max(...rows.map((row) => row[i].length)),
	);

	return rows
		.map((row) =>
			row
				.map((cell, i) => cell.padEnd(widths[i]))
				.join('  ')
				.trimEnd(),
		)
		.join('\n');
}

export const per_pass = (s: ModelSummary) =>
	s.cost_per_pass_usd === undefined
		? '—'
		: dollars(s.cost_per_pass_usd);

export function observed_pick(rows: readonly ModelSummary[]) {
	if (rows.length < 2)
		return { text: 'Only one setup tested. No comparison yet.' };

	const passed = rows.filter(
		(s) => !s.errors && s.all_pass_rate === 1,
	);

	if (!passed.length)
		return { text: 'No setup passed every attempt without errors.' };

	if (passed.length === 1)
		return {
			choice: passed[0],
			text: `Only ${passed[0].model} passed every attempt without errors.`,
		};

	if (passed.some((s) => s.cost_per_pass_usd === undefined))
		return {
			text: 'Cannot rank passing setups: some attempts have no reported cost.',
		};

	const [first, second] = passed.sort(
		(a, b) => a.mean_cost_usd - b.mean_cost_usd,
	);

	if (per_pass(first) === per_pass(second))
		return {
			text: 'Passing setups tied for the lowest reported cost.',
		};

	return {
		choice: first,
		text: `Lowest reported cost among setups passing every attempt: ${first.model} (${per_pass(first)}/pass).`,
	};
}

export function summary_table(
	summaries: readonly ModelSummary[],
): string {
	const rows = table([
		[
			'model',
			'runs',
			'errors',
			'all-pass',
			'pass@k',
			'pass^k',
			'checks',
			'rounds',
			'sec',
			'input tok',
			'output tok',
			'cost',
			'cost/pass',
		],
		...summaries.map((s) => [
			s.model,
			String(s.runs),
			String(s.errors),
			percent(s.all_pass_rate),
			percent(s.pass_at_k),
			percent(s.pass_pow_k),
			percent(s.check_pass_rate),
			s.mean_rounds.toFixed(1),
			(s.mean_duration_ms / 1000).toFixed(1),
			whole(s.mean_input_tokens),
			whole(s.mean_output_tokens),
			dollars(s.mean_cost_usd),
			per_pass(s),
		]),
	]);

	return summaries.length > 1
		? `${rows}\n${observed_pick(summaries).text}`
		: rows;
}

function verdict(result: Comparison) {
	if (!result.models.length)
		return 'No model in both files; nothing to compare.';

	if (!result.none_worse)
		return 'Do not adopt: at least one model got worse.';

	if (
		result.models.some((m) => m.baseline.errors || m.candidate.errors)
	)
		return 'Check the run errors before deciding.';

	if (result.all_better) return 'Adopt: every model got better.';

	if (result.models.length === 1) {
		const [{ baseline, candidate }] = result.models;
		const a = baseline.cost_per_pass_usd;
		const b = candidate.cost_per_pass_usd;

		if (a !== undefined && b !== undefined) {
			const delta = (b - a) / a;

			if (Math.round(Math.abs(delta) * 100) === 0)
				return 'Same pass rates and similar cost per pass.';

			return `Same pass rates. Cost per pass ${delta > 0 ? 'rose' : 'fell'} ${percent(Math.abs(delta))}.`;
		}
	}

	return 'No model got worse. Adopt if at least one got better or cost fell.';
}

export function comparison_text(result: Comparison): string {
	const rows = [
		[
			'model',
			'all-pass',
			'checks',
			'input tok',
			'output tok',
			'cost',
			'cost/pass',
			'change',
		],
		...result.models.map(
			({ baseline: a, candidate: b, model, change }) => [
				model,
				arrow(percent(a.all_pass_rate), percent(b.all_pass_rate)),
				arrow(percent(a.check_pass_rate), percent(b.check_pass_rate)),
				arrow(whole(a.mean_input_tokens), whole(b.mean_input_tokens)),
				arrow(
					whole(a.mean_output_tokens),
					whole(b.mean_output_tokens),
				),
				arrow(dollars(a.mean_cost_usd), dollars(b.mean_cost_usd)),
				arrow(per_pass(a), per_pass(b)),
				change,
			],
		),
	];

	const lines = [table(rows)];

	if (result.unmatched.length)
		lines.push(`Not in both files: ${result.unmatched.join(', ')}`);
	lines.push(verdict(result));

	return lines.join('\n');
}
