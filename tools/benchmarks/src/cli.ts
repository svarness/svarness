import {
	check_tokens,
	compare_command,
	prepare_eval,
	run_help,
} from '@svarness/eval';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { improve_command } from './improve/command.ts';
import { benchmarks, held_out, tuning } from './suite.ts';

const help_text = `Usage:
  pnpm run eval verify [--case name] [--cases dir]
  pnpm run eval run --model provider/model [--model ...] [options]
  pnpm run eval run --strategy file.json [--optimize] [--preview]
  pnpm run eval compare baseline.json candidate.json
  pnpm run eval improve --model provider/model [options]

${run_help('pnpm run eval')}
  Defaults here: --cases tools/benchmarks/cases/tuning (and
  tools/benchmarks/cases/held-out is the held-out suite), --out
  eval-results/<time>.json.

Options for improve (svarness proposes a harness change and gates it):
  --model       the cheap model the suites run on, and the proposer (required)
  --proposer    a different model for the proposer
  --confirm     a second model that must not get worse (e.g. a subscription)
  --rounds      proposals to try before giving up (default 5)
  --base        the ref changes start from (default main)
  --local       keep a passing change on its branch; open no pull request
  --db          database file for the events (default: the one svarness uses)

Real runs call your model providers and bill your account.`;

const repo_defaults = {
	cases: () => tuning,
	results: (workspace: string) => join(workspace, 'eval-results'),
	tokens: () => check_tokens(join(import.meta.dirname, '../../..')),
};

const [command, ...rest] = process.argv.slice(2);

const start_dir = process.env.PWD ?? process.cwd();

try {
	if (command === 'run' || command === 'verify') {
		const { cases_dir, only, run } = await prepare_eval(
			rest,
			start_dir,
			repo_defaults,
			help_text,
			command,
		);

		if (cases_dir === tuning || cases_dir === held_out) {
			await using scratch = await mkdtempDisposable(
				join(tmpdir(), 'svarness-benchmarks-'),
			);

			const tasks = await benchmarks(cases_dir, scratch.path, only);

			await run(tasks.map(({ item }) => item));
		} else await run();
	} else if (command === 'compare')
		await compare_command(rest, start_dir, help_text);
	else if (command === 'improve')
		await improve_command(rest, help_text);
	else throw new Error(help_text);
} catch (error) {
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
}
