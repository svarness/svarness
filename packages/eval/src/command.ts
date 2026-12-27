import { cases_folder } from '@svarness/eval-case';
import { check_tokens } from './check-tokens.ts';
import {
	compare_command,
	run_eval,
	run_help,
} from './eval/command.ts';
import { project_results } from './replay/advice.ts';

export const eval_usage = `Usage:
  svarness eval verify [--case name] [--cases dir]
  svarness eval run --model provider/model [--model ...] [options]
  svarness eval run --strategy file.json [--optimize] [--preview]
  svarness eval compare baseline.json candidate.json

Cases live in .svarness/evals/. Verify runs setup and checks without a
model. Run --preview lists the experiment without executing it.

${run_help('svarness')}
  Defaults: --cases .svarness/evals, --out
  .svarness/eval-results/<time>.json (git-ignore it).

Real runs call your model providers and bill your account.`;

export const project_defaults = () => ({
	cases: cases_folder,
	results: project_results,
	tokens: check_tokens,
});

export async function eval_main(
	args: string[],
	start: string,
	trust_setting: string,
) {
	const [command, ...rest] = args;

	if (command === '--help' || command === '-h')
		console.log(eval_usage);
	else if (command === 'run' || command === 'verify')
		await run_eval(
			rest,
			start,
			{ ...project_defaults(), trust: { setting: trust_setting } },
			eval_usage,
			command,
		);
	else if (command === 'compare')
		await compare_command(rest, start, eval_usage);
	else throw new Error(eval_usage);
}
