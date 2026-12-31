import { thinking_values } from '@svarness/domain';
import { default_auth_path, open_trust_store } from '@svarness/model';
import { open_observability_database } from '@svarness/store';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import * as v from 'valibot';
import { load_cases, type EvalCase } from '../cases.ts';
import type { CheckTokens } from '../check-tokens.ts';
import {
	experiment_plan,
	experiment_sources,
	preview_plan,
	save_choice,
	suite_hash,
} from '../experiment.ts';
import { live_sources } from '../live.ts';
import { eval_log } from '../observe.ts';
import { create_checkpoints } from '../replay/checkpoint.ts';
import {
	compare,
	comparison_text,
	read_results,
	summarize_runs,
	summary_table,
	type Results,
} from '../results.ts';
import { default_run_options, run_all } from '../run.ts';
import {
	skill_label,
	skill_trials,
	with_eval_skill,
} from '../skill.ts';
import { check_skill_name } from '../strategy/adopt.ts';
import { verify_cases } from '../verify.ts';
import { cases_trust_problem } from './trust.ts';

export type EvalDefaults = {
	cases(workspace: string): string;
	results(workspace: string): string;
	tokens(workspace: string): CheckTokens;
	trust?: { setting: string };
	sources?: typeof live_sources;
	report?: (text: string) => void;
	signal?: AbortSignal;
};

export const run_help = (command: string) => `Options for run:
  --model       provider/model to test; repeat or combine with --strategy
  --strategy    JSON file of roles and models; repeat to compare workflows
  --preview     show attempts and roles; no commands or model calls
  --optimize    test one change at a time to each strategy
  --cheaper     provider/model to try for each role with --optimize
  --save-best   write the winning strategy as a new project skill by name
  --checkpoints new suite directory for snapshots after failed tool rounds
  --attempts    attempts per case and model (default 3)
  --case        run only this case; repeat for several
  --cases       directory of cases
  --workspace   the project folder (default: where ${command} was started)
  --out         results file
  --rounds      tool rounds per turn (default ${default_run_options.rounds})
  --timeout     seconds per turn and per check (default ${default_run_options.timeout_ms / 1000})
  --thinking    thinking level for every model
  --skill       include one visible skill by name in every task prompt
  --suite       suite label on the run's events (default: the cases directory's name)
  --db          database file for the run's events (default: the database svarness uses)
  --keep        keep each run's temp directory
  --approve, --no-approve
                trust the project's cases for this run, or not`;

const parse_run = (args: string[]) =>
	parseArgs({
		args,
		options: {
			model: { type: 'string', multiple: true },
			strategy: { type: 'string', multiple: true },
			preview: { type: 'boolean' },
			optimize: { type: 'boolean' },
			cheaper: { type: 'string' },
			'save-best': { type: 'string' },
			checkpoints: { type: 'string' },
			attempts: { type: 'string', default: '3' },
			case: { type: 'string', multiple: true },
			cases: { type: 'string' },
			workspace: { type: 'string' },
			out: { type: 'string' },
			rounds: { type: 'string' },
			timeout: { type: 'string' },
			thinking: { type: 'string' },
			skill: { type: 'string' },
			suite: { type: 'string' },
			db: { type: 'string' },
			keep: { type: 'boolean', default: false },
			approve: { type: 'boolean', default: false },
			'no-approve': { type: 'boolean', default: false },
		},
	}).values;

type RunValues = ReturnType<typeof parse_run>;

async function run_target(
	values: RunValues,
	start: string,
	defaults: EvalDefaults,
) {
	const workspace = await realpath(
		resolve(start, values.workspace ?? '.'),
	);

	const cases_dir = values.cases
		? resolve(start, values.cases)
		: defaults.cases(workspace);

	if (defaults.trust && !values.preview) {
		const problem = cases_trust_problem({
			workspace,
			cases: cases_dir,
			setting: defaults.trust.setting,
			store: open_trust_store(default_auth_path()),
			...((values.approve || values['no-approve']) && {
				override: values.approve,
			}),
		});

		if (problem) throw new Error(problem);
	}

	const options = {
		...default_run_options,
		signal: defaults.signal,
		notice: defaults.report,
		repo: workspace,
		tokens: defaults.tokens(workspace),
		...(values.rounds && { rounds: Number(values.rounds) }),
		...(values.timeout && {
			timeout_ms: Number(values.timeout) * 1000,
		}),
		keep: values.keep,
		kept: ({ dir, worktree }: { dir: string; worktree?: string }) =>
			console.error(
				worktree
					? `Kept ${dir}; remove its worktree with: git -C ${workspace} worktree remove --force ${worktree}`
					: `Kept ${dir}`,
			),
	};

	return { workspace, cases_dir, options };
}

function validate_options(
	values: RunValues,
	command: string,
	help: string,
) {
	const { model, strategy, optimize, cheaper, thinking } = values;

	if (values.approve && values['no-approve']) throw new Error(help);

	for (const n of [values.attempts, values.rounds, values.timeout])
		if (
			n !== undefined &&
			(!Number.isSafeInteger(Number(n)) || Number(n) < 1)
		)
			throw new Error(help);

	if (command === 'verify') {
		if (values.preview)
			throw new Error(
				'Use verify for checks or run --preview for a plan.',
			);

		return;
	}

	if (!strategy && !model) throw new Error(help);

	if (values['save-best'] !== undefined)
		check_skill_name(values['save-best']);

	if (thinking !== undefined)
		v.parse(v.picklist(thinking_values), thinking);

	if (strategy && values.skill !== undefined)
		throw new Error(
			'Set skill in the strategy file instead of --skill.',
		);

	if (optimize && !strategy)
		throw new Error('--optimize needs --strategy.');

	if (cheaper !== undefined && !optimize)
		throw new Error('--cheaper needs --optimize.');
}

async function write_results(results: Results, out: string) {
	await mkdir(dirname(out), { recursive: true });
	await writeFile(out, JSON.stringify(results, null, '\t') + '\n');
}

export async function run_eval(
	...args: Parameters<typeof prepare_eval>
) {
	const evaluation = await prepare_eval(...args);

	return evaluation.run();
}

export async function prepare_eval(
	args: string[],
	start: string,
	defaults: EvalDefaults,
	help: string,
	command: 'run' | 'verify' = 'run',
) {
	defaults.signal?.throwIfAborted();
	const values = parse_run(args);
	validate_options(values, command, help);
	const target = await run_target(values, start, defaults);

	async function run(prepared?: EvalCase[]) {
		const original =
			prepared ?? (await load_cases(target.cases_dir, values.case));

		const report = defaults.report ?? console.log;

		if (command === 'verify') {
			const result = await verify_cases(original, target.options);
			report(result.text);

			if (!result.ok) throw new Error('Eval verification failed.');

			return;
		}

		const { cases, skill } = await with_eval_skill(
			original,
			target.workspace,
			values.skill,
		);

		const plan = await experiment_plan(
			start,
			target.workspace,
			values,
		);

		if (skill) report(`Skill: ${skill_label(skill)}`);
		report(
			preview_plan(plan, cases.length * Number(values.attempts)),
		);

		if (values.preview) return;
		await run_prepared({
			start,
			defaults,
			values,
			target,
			original,
			cases,
			skill,
			plan,
		});
	}

	return { cases_dir: target.cases_dir, only: values.case, run };
}

type PreparedTrial = {
	target: Awaited<ReturnType<typeof run_target>>;
	original: EvalCase[];
	start: string;
	defaults: EvalDefaults;
	values: RunValues;
	cases: EvalCase[];
	skill: Results['skill'];
	plan: Awaited<ReturnType<typeof experiment_plan>>;
};

function results_path(
	{ values, start, defaults, target }: PreparedTrial,
	started_at: string,
) {
	return values.out
		? resolve(start, values.out)
		: join(
				defaults.results(target.workspace),
				`${started_at.replaceAll(':', '-')}.json`,
			);
}

async function run_prepared(trial: PreparedTrial) {
	const {
		target,
		original,
		cases,
		skill,
		plan,
		start,
		defaults,
		values,
	} = trial;

	const { workspace, cases_dir } = target;
	const report = defaults.report ?? console.log;
	const progress = defaults.report ?? console.error;
	const attempts = Number(values.attempts);
	const models = plan.labels;

	const sources = await experiment_sources(
		plan,
		defaults.sources ?? live_sources,
	);

	const started_at = new Date().toISOString();

	const checkpoint = values.checkpoints
		? create_checkpoints(resolve(start, values.checkpoints), original)
		: undefined;

	if (!defaults.sources)
		progress('Real model calls bill your providers.');

	using db = open_observability_database(
		values.db && resolve(start, values.db),
	);

	const store = eval_log(db, progress);

	const options = {
		...target.options,
		checkpoint,
		observation: {
			store,
			eval_run_id: crypto.randomUUID(),
			suite: values.suite ?? basename(cases_dir),
		},
	};

	const runs = await run_all(
		cases,
		sources,
		attempts,
		options,
		(run) =>
			progress(
				`${run.model} ${run.case}#${run.attempt}: ${run.passed ? 'pass' : 'fail'}${run.error ? ` (${run.error})` : ''}`,
			),
	);

	const out = results_path(trial, started_at);
	defaults.signal?.throwIfAborted();
	await write_results(
		{
			version: 1,
			started_at,
			attempts,
			models,
			runs,
			skill,
			thinking: values.thinking,
			suite_hash: await suite_hash(original),
			...(plan.fingerprints.length && {
				strategies: plan.fingerprints,
			}),
		},
		out,
	);
	const summaries = summarize_runs(runs);
	report(summary_table(summaries));
	report(`Results: ${out}`);

	if (values['save-best']) {
		defaults.signal?.throwIfAborted();
		report(
			await save_choice(
				workspace,
				values['save-best'],
				plan,
				summaries,
				values.skill,
			),
		);
	}

	if (!defaults.report)
		report(
			`Events: ${db.filename} (run ${options.observation.eval_run_id})`,
		);
}

export async function compare_command(
	args: string[],
	start: string,
	help: string,
) {
	const [baseline, candidate] = args;

	if (!baseline || !candidate || args.length !== 2)
		throw new Error(help);

	const before = await read_results(resolve(start, baseline));
	const after = await read_results(resolve(start, candidate));

	if (
		before.suite_hash &&
		after.suite_hash &&
		before.suite_hash !== after.suite_hash
	)
		throw new Error(
			'Case definitions differ. Compare the same prompts, setup, commits, fixtures and checks.',
		);

	if (before.skill || after.skill) {
		if (skill_trials(before) !== skill_trials(after))
			throw new Error(
				'Skill comparisons need the same models, cases, checks and attempts.',
			);

		console.log(
			`Skill: ${skill_label(before.skill)} -> ${skill_label(after.skill)}`,
		);
	}

	console.log(comparison_text(compare(before, after)));
}
