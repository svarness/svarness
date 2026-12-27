import type { Results } from '@svarness/eval';
import {
	failures_of,
	not_worse_gate,
	results_cost,
	tuning_gate,
	type EvalFailure,
	type GateStep,
} from './gate.ts';
import {
	pattern_of,
	proposer_prompt,
	pull_request_body,
	type TriedChange,
} from './text.ts';

export type Suite = 'tuning' | 'held-out';

export type ProposerTurn = {
	reply: string;
	session_id: string;
	cost_usd: number;
	error?: string;
	tool_errors: string[];
};

export type ArgvResult = { code: number; output: string };

export type ImprovePorts = {
	add_worktree(
		branch: string | undefined,
		ref: string,
	): Promise<string>;
	remove_worktree(dir: string, branch?: string): Promise<void>;
	shell(dir: string, argv: readonly string[]): Promise<ArgvResult>;
	run_suite(
		dir: string,
		suite: Suite,
		model: string,
	): Promise<Results>;
	evidence(failures: readonly EvalFailure[]): Promise<string>;
	propose(dir: string, prompt: string): Promise<ProposerTurn>;
	open_pr(
		dir: string,
		branch: string,
		title: string,
		body: string,
	): Promise<string>;
	log(line: string): void;
};

export type ImproveOptions = {
	base: string;
	model: string;
	confirm?: string;
	rounds: number;
	run_id: string;
	skill: string;
	pr: boolean;
};

export type RoundRecord = {
	round: number;
	branch: string;
	pattern: string;
	steps: GateStep[];
	kept: boolean;
	cost_usd: number;
	proposer: ProposerTurn;
};

export type ImproveRun = {
	rounds: RoundRecord[];
	kept?: { branch: string; pull_request?: string };
	cost_usd: number;
	stopped?: string;
};

type Baseline = {
	tuning: Results;
	held_out: Results;
	confirm?: Results;
};

async function prepare(ports: ImprovePorts, dir: string) {
	const install = await ports.shell(dir, [
		'pnpm',
		'install',
		'--frozen-lockfile',
	]);

	if (install.code !== 0)
		throw new Error(
			`pnpm install failed in ${dir}:\n${install.output}`,
		);
}

async function baseline_of(
	ports: ImprovePorts,
	options: ImproveOptions,
): Promise<Baseline> {
	const dir = await ports.add_worktree(undefined, options.base);

	try {
		await prepare(ports, dir);
		ports.log(
			`Baseline: tuning and held-out suites on ${options.model}`,
		);

		return {
			tuning: await ports.run_suite(dir, 'tuning', options.model),
			held_out: await ports.run_suite(dir, 'held-out', options.model),
			...(options.confirm && {
				confirm: await ports.run_suite(
					dir,
					'tuning',
					options.confirm,
				),
			}),
		};
	} finally {
		await ports.remove_worktree(dir);
	}
}

async function gate(
	ports: ImprovePorts,
	dir: string,
	options: ImproveOptions,
	baseline: Baseline,
): Promise<{ steps: GateStep[]; cost_usd: number }> {
	const steps: GateStep[] = [];
	let cost_usd = 0;

	const changed = await ports.shell(dir, [
		'git',
		'status',
		'--porcelain',
	]);

	if (!changed.output.trim()) {
		steps.push({
			name: 'a change was made',
			passed: false,
			detail: 'The proposer left no changes.',
		});

		return { steps, cost_usd };
	}

	for (const argv of [
		['pnpm', 'run', 'check'],
		['pnpm', 'run', 'test'],
	]) {
		const result = await ports.shell(dir, argv);
		steps.push({
			name: argv.join(' '),
			passed: result.code === 0,
			detail: result.output.slice(-4000),
		});

		if (result.code !== 0) return { steps, cost_usd };
	}

	const tuning = await ports.run_suite(dir, 'tuning', options.model);
	cost_usd += results_cost(tuning);
	steps.push(tuning_gate(baseline.tuning, tuning, options.model));

	if (!steps.at(-1)!.passed) return { steps, cost_usd };

	const held_out = await ports.run_suite(
		dir,
		'held-out',
		options.model,
	);

	cost_usd += results_cost(held_out);
	steps.push(
		not_worse_gate(
			`held-out suite on ${options.model}`,
			baseline.held_out,
			held_out,
		),
	);

	if (!steps.at(-1)!.passed || !options.confirm || !baseline.confirm)
		return { steps, cost_usd };

	const confirm = await ports.run_suite(
		dir,
		'tuning',
		options.confirm,
	);

	steps.push(
		not_worse_gate(
			`tuning suite on ${options.confirm}`,
			baseline.confirm,
			confirm,
		),
	);

	return { steps, cost_usd };
}

async function keep_change(
	ports: ImprovePorts,
	dir: string,
	branch: string,
	record: RoundRecord,
	options: ImproveOptions,
) {
	await ports.shell(dir, ['git', 'add', '-A']);
	await ports.shell(dir, [
		'git',
		'commit',
		'-q',
		'-m',
		record.pattern,
	]);

	if (!options.pr) return { branch };

	const body = pull_request_body(
		record.pattern,
		record.proposer.reply,
		record.steps,
		record.proposer.tool_errors,
	);

	return {
		branch,
		pull_request: await ports.open_pr(
			dir,
			branch,
			record.pattern,
			body,
		),
	};
}

export async function improve(
	ports: ImprovePorts,
	options: ImproveOptions,
): Promise<ImproveRun> {
	const baseline = await baseline_of(ports, options);

	let cost_usd =
		results_cost(baseline.tuning) + results_cost(baseline.held_out);

	const failures = failures_of(baseline.tuning);

	if (!failures.length)
		return {
			rounds: [],
			cost_usd,
			stopped:
				'Every tuning run passed: add harder cases before improving the harness.',
		};

	const evidence = await ports.evidence(failures);
	const rounds: RoundRecord[] = [];
	const tried: TriedChange[] = [];

	for (let round = 1; round <= options.rounds; round++) {
		const branch = `improve/${options.run_id}-${round}`;
		const dir = await ports.add_worktree(branch, options.base);
		let kept = false;

		try {
			await prepare(ports, dir);
			ports.log(`Round ${round}: proposing`);

			const proposer = await ports.propose(
				dir,
				proposer_prompt(evidence, tried, options.skill),
			);

			const pattern = pattern_of(proposer.reply);
			ports.log(`Round ${round}: ${pattern}`);
			const result = await gate(ports, dir, options, baseline);
			const round_cost = result.cost_usd + proposer.cost_usd;
			cost_usd += round_cost;
			kept = result.steps.every((step) => step.passed);

			const record = {
				round,
				branch,
				pattern,
				steps: result.steps,
				kept,
				cost_usd: round_cost,
				proposer,
			};

			rounds.push(record);

			if (kept)
				return {
					rounds,
					cost_usd,
					kept: await keep_change(
						ports,
						dir,
						branch,
						record,
						options,
					),
				};

			const failed = result.steps.find((step) => !step.passed)!;
			tried.push({ pattern, reason: `failed ${failed.name}` });
		} finally {
			await ports.remove_worktree(dir, kept ? undefined : branch);
		}
	}

	return { rounds, cost_usd };
}
