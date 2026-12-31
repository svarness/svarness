import { eval_log, live_sources } from '@svarness/eval';
import { open_observability_database } from '@svarness/store';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { improve, type ImproveRun } from './index.ts';
import { live_ports } from './live.ts';

const repo_root = resolve(import.meta.dirname, '../../../..');

const skill_path = join(
	repo_root,
	'.agents',
	'skills',
	'harness-evals',
	'SKILL.md',
);

const dollars = (value: number) => `$${value.toFixed(3)}`;

function outcome_of(run: ImproveRun) {
	if (run.stopped) return run.stopped;

	if (!run.kept) return 'No change passed the gate.';

	const link = run.kept.pull_request
		? `: ${run.kept.pull_request}`
		: '';

	return `Kept on ${run.kept.branch}${link}`;
}

export function run_summary(run: ImproveRun, model: string): string {
	const rounds = run.rounds.map((round) => {
		const steps = round.steps
			.map(
				(step) =>
					`  - ${step.passed ? 'passed' : 'FAILED'}: ${step.name} (${step.detail.split('\n')[0]})`,
			)
			.join('\n');

		const errors = round.proposer.tool_errors.length
			? `\n  Proposer tool errors:\n${round.proposer.tool_errors.map((error) => `  - ${error}`).join('\n')}`
			: '';

		const crash = round.proposer.error
			? `\n  Proposer turn error: ${round.proposer.error}`
			: '';

		return `- Round ${round.round} (${round.kept ? 'kept' : 'dropped'}, ${dollars(round.cost_usd)}, proposer session ${round.proposer.session_id}): ${round.pattern}\n${steps}${errors}${crash}`;
	});

	const outcome = outcome_of(run);

	return `# eval improve on ${model}\n\n${outcome}\n\nCost (cheap model and proposer): ${dollars(run.cost_usd)}\n\n${rounds.join('\n\n')}\n`;
}

export async function improve_command(args: string[], help: string) {
	const { values } = parseArgs({
		args,
		options: {
			model: { type: 'string' },
			proposer: { type: 'string' },
			confirm: { type: 'string' },
			rounds: { type: 'string', default: '5' },
			base: { type: 'string', default: 'main' },
			local: { type: 'boolean', default: false },
			db: { type: 'string' },
		},
	});

	const rounds = Number(values.rounds);

	if (!values.model || !Number.isInteger(rounds) || rounds < 1)
		throw new Error(help);

	const [proposer] = await live_sources([
		values.proposer ?? values.model,
	]);

	using db = open_observability_database(values.db);

	const store = eval_log(db, console.error);

	const run_id = new Date().toISOString().replaceAll(':', '-');

	console.error(
		`Improving the harness on ${values.model}: up to ${rounds} rounds. This bills your provider.`,
	);

	const run = await improve(
		live_ports({
			repo: repo_root,
			store,
			proposer: proposer,
			eval_run_id: crypto.randomUUID(),
			base: values.base,
			log: (line) => console.error(line),
		}),
		{
			base: values.base,
			model: values.model,
			...(values.confirm && { confirm: values.confirm }),
			rounds,
			run_id,
			skill: await readFile(skill_path, 'utf8'),
			pr: !values.local,
		},
	);

	const out = join(repo_root, 'eval-results', `improve-${run_id}.md`);
	await mkdir(dirname(out), { recursive: true });
	const summary = run_summary(run, values.model);
	await writeFile(out, summary);
	console.log(summary);
	console.log(`Summary: ${out}`);
}
