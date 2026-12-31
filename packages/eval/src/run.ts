import { error_text, request_totals } from '@svarness/core';
import type { ChatModel, WorkspaceTools } from '@svarness/domain';
import { run_check } from '@svarness/local';
import type { ObservabilityStore } from '@svarness/store';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CaseStart, EvalCase } from './cases.ts';
import {
	check_tokens,
	expand_tokens,
	type CheckTokens,
} from './check-tokens.ts';
import type { CheckpointRecorder } from './replay/checkpoint.ts';
import type { CheckOutcome, RunRecord } from './results.ts';
import { strategy_turn, type ActiveStep } from './strategy/turn.ts';

export type ModelSource = {
	name: string;
	strategy?: ActiveStep[];
	create(tools: WorkspaceTools): ChatModel;
};

export type EvalObservation = {
	store: ObservabilityStore;
	eval_run_id: string;
	suite: string;
};

export type RunOptions = {
	signal?: AbortSignal;
	observation?: EvalObservation;
	checkpoint?: CheckpointRecorder;
	notice?: (text: string) => void;
	rounds: number;
	timeout_ms: number;
	keep?: boolean;
	kept?: (kept: { dir: string; worktree?: string }) => void;
	tmp?: string;
	repo?: string;
	tokens?: CheckTokens;
};

export const default_run_options: RunOptions = {
	rounds: 30,
	timeout_ms: 600_000,
};

const reply_env = 'SVARNESS_EVAL_REPLY';

function command_signal({ timeout_ms, signal }: RunOptions) {
	const timeout = AbortSignal.timeout(timeout_ms);

	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function run_checks(
	dir: string,
	eval_case: EvalCase,
	options: RunOptions,
	env: Readonly<Record<string, string>>,
): Promise<CheckOutcome[]> {
	const outcomes: CheckOutcome[] = [];
	const tokens = options.tokens ?? check_tokens(process.cwd());

	for (const { name, argv } of eval_case.checks) {
		try {
			const result = await run_check(
				dir,
				argv.map((arg) => expand_tokens(arg, eval_case.dir, tokens)),
				command_signal(options),
				env,
			);

			outcomes.push({
				name,
				passed: result.exitCode === 0,
				exit_code: result.exitCode,
			});
		} catch {
			outcomes.push({ name, passed: false, exit_code: null });
		}

		options.signal?.throwIfAborted();
	}

	return outcomes;
}

async function must_run(
	dir: string,
	argv: readonly string[],
	options: RunOptions,
	what: string,
) {
	const result = await run_check(dir, argv, command_signal(options));

	if (result.exitCode !== 0)
		throw new Error(`${what}: ${result.command}\n${result.output}`);

	return result.output;
}

async function check_out_base(
	tree: string,
	start: Extract<CaseStart, { kind: 'base' }>,
	options: RunOptions,
) {
	const { repo } = options;

	if (!repo) throw new Error('A base case needs a project folder.');

	const prefix = await must_run(
		repo,
		['git', 'rev-parse', '--show-prefix'],
		options,
		'Checkout failed',
	);

	await must_run(
		repo,
		['git', 'worktree', 'add', '-q', '--detach', tree, start.commit],
		options,
		'Checkout failed',
	);

	if (start.patch)
		await must_run(
			tree,
			['git', 'apply', start.patch],
			options,
			'Patch failed',
		);

	return join(tree, prefix.trim());
}

async function prepare_workspace(
	root: string,
	eval_case: EvalCase,
	options: RunOptions,
	made: (dir: string, worktree?: string) => void,
) {
	const { start } = eval_case;
	let dir = join(root, 'workspace');

	if (start.kind === 'fixture') {
		await cp(start.dir, dir, {
			recursive: true,
			filter:
				options.signal &&
				(() => {
					options.signal?.throwIfAborted();

					return true;
				}),
		});
		made(dir);
	} else {
		const tree = join(root, 'tree');
		made(tree, tree);
		dir = await check_out_base(tree, start, options);
		made(dir, tree);
	}

	for (const argv of eval_case.setup)
		await must_run(dir, argv, options, 'Setup failed');

	return dir;
}

async function run_checks_on_turn(
	dir: string,
	eval_case: EvalCase,
	options: RunOptions,
	reply: { path: string; text: string },
) {
	options.signal?.throwIfAborted();
	await writeFile(reply.path, reply.text);

	return run_checks(dir, eval_case, options, {
		[reply_env]: reply.path,
	});
}

async function remove_worktree(repo: string, dir: string) {
	await run_check(repo, [
		'git',
		'worktree',
		'remove',
		'--force',
		'--force',
		dir,
	]).catch(() => undefined);
}

export type CaseOracle = {
	patch?: string;
	reply?: string;
};

export async function run_case(
	eval_case: EvalCase,
	options: RunOptions,
	run_turn?: (
		dir: string,
		check: (reply: string) => Promise<CheckOutcome[]>,
	) => ReturnType<typeof strategy_turn>,
	oracle?: CaseOracle,
) {
	const { signal } = options;
	signal?.throwIfAborted();

	const root = await mkdtemp(
		join(options.tmp ?? tmpdir(), `svarness-eval-${eval_case.name}-`),
	);

	let dir = join(root, 'workspace');
	let worktree: string | undefined;

	const check = (text: string) =>
		run_checks_on_turn(dir, eval_case, options, {
			path: join(root, 'reply.txt'),
			text,
		});

	const started = Date.now();
	let turn: Awaited<ReturnType<typeof strategy_turn>> | undefined;
	let error: string | undefined;

	try {
		try {
			dir = await prepare_workspace(
				root,
				eval_case,
				options,
				(made, tree) => {
					dir = made;
					worktree = tree;
				},
			);

			if (oracle?.patch)
				await must_run(
					dir,
					['git', 'apply', '--whitespace=nowarn', oracle.patch],
					options,
					'Oracle patch failed',
				);

			signal?.throwIfAborted();
			turn = await run_turn?.(dir, check);
			error = turn?.error;
		} catch (thrown) {
			signal?.throwIfAborted();

			if (!run_turn) throw thrown;
			error = error_text(thrown);
		}

		const duration_ms = Date.now() - started;

		const checks =
			turn?.checked ??
			(await check(turn?.reply ?? oracle?.reply ?? ''));

		return { turn, checks, duration_ms, error };
	} finally {
		if (options.keep && !signal?.aborted)
			options.kept?.({ dir, worktree });
		else {
			if (worktree && options.repo)
				await remove_worktree(options.repo, worktree);

			await rm(root, { recursive: true, force: true });
		}

		signal?.throwIfAborted();
	}
}

export async function run_attempt(
	eval_case: EvalCase,
	attempt: number,
	source: ModelSource,
	options: RunOptions = default_run_options,
): Promise<RunRecord> {
	const session_id = crypto.randomUUID();
	const { observation, checkpoint } = options;

	const { turn, checks, duration_ms, error } = await run_case(
		eval_case,
		options,
		(dir, check) => {
			observation?.store.label_eval_run({
				session_id,
				eval_run_id: observation.eval_run_id,
				suite: observation.suite,
				case_name: eval_case.name,
				attempt,
				model: source.name,
			});

			return strategy_turn(
				dir,
				eval_case.prompt,
				source,
				{
					rounds: options.rounds,
					timeout_ms: options.timeout_ms,
					signal: options.signal,
					notice: options.notice,
					session_id,
					...(observation && { store: observation.store }),
					...(checkpoint && {
						on_round: (round: readonly unknown[]) =>
							checkpoint(eval_case, dir, round, session_id),
					}),
					workspace_label:
						eval_case.start.kind === 'fixture'
							? join(eval_case.dir, 'fixture')
							: (options.repo ?? eval_case.dir),
				},
				check,
			);
		},
	);

	return {
		case: eval_case.name,
		attempt,
		model: source.name,
		session_id,
		checks,
		passed: checks.every((check) => check.passed),
		...request_totals(turn?.requests ?? []),
		duration_ms,
		...(turn?.steps && { steps: turn.steps }),
		...(error !== undefined && { error }),
	};
}

export async function run_all(
	cases: readonly EvalCase[],
	sources: readonly ModelSource[],
	attempts: number,
	options: RunOptions = default_run_options,
	on_run?: (record: RunRecord) => void,
): Promise<RunRecord[]> {
	const records: RunRecord[] = [];

	for (const source of sources)
		for (const eval_case of cases)
			for (let attempt = 1; attempt <= attempts; attempt++) {
				const record = await run_attempt(
					eval_case,
					attempt,
					source,
					options,
				);

				records.push(record);
				on_run?.(record);
			}

	options.signal?.throwIfAborted();

	return records;
}
