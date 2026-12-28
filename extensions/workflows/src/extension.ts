import type { CommandReport, Evaluation, HarnessApi } from 'svarness';
import {
	project_text,
	recommendation,
	workflow_advice,
	type WorkflowSources,
} from './advice.ts';
import {
	parse_save,
	save_action,
	save_result,
	turn_list,
} from './capture.ts';
import { preview_comparison } from './comparison.ts';
import type { WorkflowSession } from './replay.ts';
import { eval_turns, save_case, type SaveHost } from './save.ts';
import { workflow_tool, type WorkflowApi } from './tool.ts';

export { compare_offline, preview_comparison } from './comparison.ts';

const preview = {
	command: '/eval compare preview [attempts]',
	description:
		'Preview offline solo and team checks without starting agents.',
};

const eval_guide: CommandReport = {
	title: 'Project evals',
	sections: [],
	actions: [
		{
			command: '/eval save [name]',
			description:
				'Save the latest turn that changed files as a case.',
		},
		{
			command: '/eval turns',
			description: 'List file-changing turns in this session.',
		},
		{
			command: '/eval recommend [case]',
			description: 'Compare models and check session history.',
		},
		preview,
		{
			command: '/eval help',
			description: 'Choose a turn and add a check.',
		},
	],
};

const save_help: CommandReport = {
	title: 'Save an eval case',
	summary: '/eval save [name] [--turn N] [-- command args…]',
	sections: [
		{
			text: 'Use /eval turns for numbers. Without a name, the session title or prompt supplies one.',
		},
		{
			title: 'Example',
			text: '/eval save fix --turn 2 -- node --test "login test.js"',
		},
		{
			title: 'Arguments',
			text: 'After --, whitespace separates arguments outside single or double quotes. Adjacent parts join. No shell or escapes; quote literal backslashes.',
		},
		{
			title: 'Saved files',
			text: 'Saves the prompt and optional check in .svarness/evals/<name>/case.json without running the check. Keep secrets out.',
		},
	],
	actions: [preview],
};

export async function eval_command(
	args: string,
	{ signal, capture }: { signal: AbortSignal; capture?: SaveHost },
	host?: WorkflowSources,
): Promise<CommandReport> {
	signal.throwIfAborted();
	const command = args.trim();

	if (command === 'help') return save_help;

	if (/^compare(?:\s|$)/.test(command)) {
		const match = /^compare\s+preview(?:\s+(\d+))?$/.exec(command);

		if (!match)
			return {
				title: 'Offline comparison',
				sections: [],
				actions: [preview],
			};

		return {
			title: 'Comparison preview',
			sections: [{ text: preview_comparison(Number(match[1] ?? 1)) }],
		};
	}

	if (!host) return eval_guide;

	if (command === 'turns')
		return capture
			? turn_list(eval_turns(capture.session.turns().turns))
			: eval_guide;

	if (!args)
		return {
			...eval_guide,
			sections: [
				{ text: await project_text(host) },
				{ text: 'Ask “Which model should I try for this project?”' },
			],
		};

	const match = /^recommend(?:\s+(\S+))?$/.exec(args);

	if (match) {
		if (
			match[1] &&
			!new RegExp(host.case_name_pattern).test(match[1])
		)
			return eval_guide;

		return {
			title: 'Model recommendation',
			sections: (await recommendation(host, match[1])).map(
				(text) => ({ text }),
			),
		};
	}

	if (command.split(/\s/, 1)[0] !== save_action) return eval_guide;

	const options = parse_save(
		command.slice(save_action.length),
		host.case_name_pattern,
	);

	if (!capture || !options) return eval_guide;

	return save_result(await save_case(capture, options, signal));
}

type Api = WorkflowApi &
	Pick<HarnessApi, 'register_command' | 'register_tool'>;

export function register_workflows(api: Api, engine: Evaluation) {
	const sources = (session?: WorkflowSession): WorkflowSources => ({
		case_name_pattern: engine.case_name_pattern,
		error_text: api.helpers.error_text,
		model_history: () => session?.model_history(),
		async eval_advice(name) {
			if (!session) throw new Error('No active session.');

			try {
				return session.redact(
					await engine.project_advice(api.cwd, name),
				);
			} catch (error) {
				throw new Error(
					session.redact(api.helpers.error_text(error)),
				);
			}
		},
	});

	api.register_command({
		name: 'eval',
		description:
			'Compare models and save eval cases: compare preview, recommend, save, turns, help',
		changes: true,
		takes_args: true,
		run: (args, { signal, session }) =>
			eval_command(
				args,
				{
					signal,
					capture: session && { workspace: api.cwd, engine, session },
				},
				sources(session),
			),
	});
	api.register_tool(
		workflow_advice(sources(), (signal) =>
			sources(api.session(signal)),
		),
	);
	api.register_tool(workflow_tool(api, engine));
}

export default async function workflows(
	api: Api & Pick<HarnessApi, 'runtime_url'>,
) {
	const url = new URL(api.runtime_url);

	const module_url = new URL(
		url.pathname.endsWith('.ts') ? './eval.ts' : './eval.js',
		url,
	);

	const { evaluation }: { evaluation: Evaluation } = await import(
		module_url.href
	);

	register_workflows(api, evaluation);
}
