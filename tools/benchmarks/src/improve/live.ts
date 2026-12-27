import { request_totals } from '@svarness/core';
import {
	headless_turn,
	read_results,
	type ModelSource,
} from '@svarness/eval';
import { run_check } from '@svarness/local';
import type { ObservabilityStore } from '@svarness/observability';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EvalFailure } from './gate.ts';
import type {
	ArgvResult,
	ImprovePorts,
	ProposerTurn,
	Suite,
} from './index.ts';

const max_output = 20_000;

const proposer_rounds = 120;
const proposer_timeout_ms = 45 * 60_000;

export async function run_argv(
	dir: string,
	argv: readonly string[],
	env?: Record<string, string>,
): Promise<ArgvResult> {
	const { exitCode, output } = await run_check(
		dir,
		argv,
		undefined,
		env,
	);

	return { code: exitCode ?? 1, output: output.slice(-max_output) };
}

async function must(dir: string, argv: readonly string[]) {
	const result = await run_argv(dir, argv);

	if (result.code !== 0)
		throw new Error(`${argv.join(' ')} failed:\n${result.output}`);

	return result.output;
}

function run_evidence(
	store: ObservabilityStore,
	failure: EvalFailure,
) {
	const head = `## ${failure.case} (attempt ${failure.attempt}): failed ${failure.failed_checks.join(', ') || 'no check'}${failure.error ? `; turn error: ${failure.error}` : ''}`;

	if (!failure.session_id) return head;
	const trace = store.trace(failure.session_id);

	const spans = trace.prompts
		.flatMap((prompt) => prompt.runs.flatMap((run) => run.spans))
		.filter((span) => span.kind !== 'request');

	const lines = spans.slice(-8).map((span) => {
		const detail = store.span(failure.session_id!, span.id);
		const args = detail?.arguments?.slice(0, 300) ?? '';

		const error = span.failed
			? ` FAILED: ${span.error_text?.slice(0, 300) ?? ''}`
			: '';

		return `- ${span.name} ${args.replaceAll('\n', ' ')}${error}`;
	});

	return `${head}\nLast tool calls:\n${lines.join('\n') || '- none'}`;
}

export type LiveConfig = {
	repo: string;
	store: ObservabilityStore;
	proposer: ModelSource;
	eval_run_id: string;
	base: string;
	log: (line: string) => void;
};

async function add_worktree(
	repo: string,
	branch: string | undefined,
	ref: string,
) {
	const dir = await mkdtemp(join(tmpdir(), 'svarness-improve-'));
	await rm(dir, { recursive: true });
	const target = branch ? ['-b', branch] : ['--detach'];
	await must(repo, [
		'git',
		'worktree',
		'add',
		'-q',
		...target,
		dir,
		ref,
	]);

	return dir;
}

async function remove_worktree(
	repo: string,
	dir: string,
	branch?: string,
) {
	await run_argv(repo, ['git', 'worktree', 'remove', '--force', dir]);

	if (branch) await run_argv(repo, ['git', 'branch', '-D', branch]);
}

async function run_suite(
	config: LiveConfig,
	dir: string,
	suite: Suite,
	model: string,
) {
	const out = join(
		await mkdtemp(join(tmpdir(), 'svarness-improve-results-')),
		'results.json',
	);

	const argv = ['pnpm', 'run', 'eval', 'run'];
	const cases = `tools/benchmarks/cases/${suite}`;
	const flags = ['--model', model, '--cases', cases, '--out', out];

	const result = await run_argv(dir, [...argv, ...flags], {
		PWD: dir,
	});

	if (result.code !== 0)
		throw new Error(`eval run failed in ${dir}:\n${result.output}`);

	config.log(result.output.trim().split('\n').slice(-6).join('\n'));

	return read_results(out);
}

function tool_errors_of(
	store: ObservabilityStore,
	session_id: string,
) {
	return store
		.trace(session_id)
		.prompts.flatMap((prompt) =>
			prompt.runs.flatMap((run) => run.spans),
		)
		.filter((span) => span.failed && span.kind !== 'request')
		.map((span) => {
			const first = (span.error_text ?? '').split('\n')[0] ?? '';

			return `${span.name}: ${first.slice(0, 200)}`;
		});
}

async function propose(
	config: LiveConfig,
	dir: string,
	prompt: string,
): Promise<ProposerTurn> {
	const session_id = crypto.randomUUID();

	config.store.label_eval_run({
		session_id,
		eval_run_id: config.eval_run_id,
		suite: 'proposer',
		case_name: 'improve',
		attempt: 1,
		model: config.proposer.name,
	});

	const turn = await headless_turn(dir, prompt, config.proposer, {
		rounds: proposer_rounds,
		timeout_ms: proposer_timeout_ms,
		session_id,
		store: config.store,
		workspace_label: config.repo,
	});

	return {
		reply: turn.reply,
		session_id,
		cost_usd: request_totals(turn.requests).cost_usd,
		tool_errors: tool_errors_of(config.store, session_id),
		...(turn.error !== undefined && { error: turn.error }),
	};
}

async function open_pr(
	base: string,
	dir: string,
	branch: string,
	title: string,
	body: string,
) {
	await must(dir, ['git', 'push', '-q', '-u', 'origin', branch]);

	const file = join(
		await mkdtemp(join(tmpdir(), 'svarness-improve-pr-')),
		'body.md',
	);

	await writeFile(file, body);
	const target = ['--base', base, '--head', branch, '--title', title];
	const argv = ['gh', 'pr', 'create', ...target, '--body-file', file];

	return (await must(dir, argv)).trim();
}

export function live_ports(config: LiveConfig): ImprovePorts {
	return {
		add_worktree: (branch, ref) =>
			add_worktree(config.repo, branch, ref),
		remove_worktree: (dir, branch) =>
			remove_worktree(config.repo, dir, branch),
		shell: (dir, argv) => run_argv(dir, argv),
		run_suite: (dir, suite, model) =>
			run_suite(config, dir, suite, model),
		evidence: async (failures) =>
			failures
				.map((failure) => run_evidence(config.store, failure))
				.join('\n\n'),
		propose: (dir, prompt) => propose(config, dir, prompt),
		open_pr: (dir, branch, title, body) =>
			open_pr(config.base, dir, branch, title, body),
		log: config.log,
	};
}
