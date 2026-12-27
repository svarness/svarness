import { validate_tool_arguments, type ToolCall } from '@svarness/ai';
import type {
	CommandRequest,
	ContextStore,
	JsonValue,
	ReplyInput,
	ToolDisplay,
} from '@svarness/domain';
import { define_tool } from './definition.ts';
import {
	invalid_args,
	preview_limit,
	tool_result,
} from './result.ts';

export const command_tool_name = 'run_command';

// What a script receives as `data`: the same run the model sees as text.
export const command_output_schema = {
	type: 'object',
	properties: {
		output: {
			type: 'string',
			description:
				'Combined stdout and stderr, with no exit status, page or log notes.',
		},
		exit_code: {
			type: ['integer', 'null'],
			description:
				"The process's exit code, or null when it had none. Nonzero is not an error in a script.",
		},
		timed_out: {
			type: 'boolean',
			description: 'The command was stopped by its timeout.',
		},
		truncated: {
			type: 'boolean',
			description: 'The command printed more than `output` keeps.',
		},
		omitted: {
			type: 'integer',
			description: 'How many characters `output` left out.',
		},
		duration_ms: {
			type: 'integer',
			description: 'How long the command took to finish.',
		},
		full_output_path: {
			type: 'string',
			description:
				'File holding all of the output when the runner saved it.',
		},
		full_output_error: {
			type: 'string',
			description: 'Why the runner could not save the full output.',
		},
	},
	required: [
		'output',
		'exit_code',
		'timed_out',
		'truncated',
		'omitted',
		'duration_ms',
	],
} as const;

// Larger delays overflow Node timers and fire almost immediately.
const max_timer_seconds = 2_147_483_647 / 1000;

export const command_tool = define_tool(
	command_tool_name,
	'Run a shell command with bash -c in the workspace root. Returns exit status and combined stdout/stderr. Long output shows the end and where to retrieve more. Use codemode to filter large logs or diffs locally. No stdin. Redirect output for long-running background jobs.',
	{
		command: {
			type: 'string',
			description: 'The shell command to execute.',
		},
		timeout_seconds: {
			type: 'number',
			description: 'Optional timeout in seconds. No default timeout.',
		},
	},
	['command'],
);

export function command_preview(text: string, context: ContextStore) {
	// The runner separates exit status and any log path from stdout/stderr.
	const separator = text.indexOf('\n\n');

	const start =
		separator >= 0 && separator < preview_limit ? separator + 2 : 0;

	if (text.length - start <= preview_limit) return text;

	const { id, chunks } = context.capture({
		tool: command_tool_name,
		summary: command_tool_name,
		text,
	});

	const receipt = `[Showing the end. Saved as context source ${id} in ${chunks} chunks. Use context_search or context_get.]`;
	// Skip the low surrogate if the start falls inside a character.
	const cut = text.length - preview_limit;

	const preview = text.slice(
		text.codePointAt(cut - 1)! > 0xffff ? cut + 1 : cut,
	);

	return `${text.slice(0, start)}${receipt}\n${preview}`;
}

function parse_args(call: ToolCall): CommandRequest | undefined {
	try {
		const args: CommandRequest = validate_tool_arguments(
			command_tool,
			call,
		);

		const seconds = args.timeout_seconds;

		if (
			seconds === undefined ||
			(seconds > 0 && seconds <= max_timer_seconds)
		)
			return args;
	} catch {
		return undefined;
	}
}

export async function run_command_call(
	call: ToolCall,
	on_command: NonNullable<ReplyInput['on_command']>,
	{
		signal,
		context,
		full_text,
	}: ReplyInput & { full_text?: boolean },
	display: ToolDisplay,
	on_tool: (name: string) => void,
	capture?: (data: JsonValue) => void,
) {
	const args = parse_args(call);

	if (!args)
		return invalid_args(
			call,
			`expected a command string and an optional positive timeout_seconds up to ${max_timer_seconds}`,
		);
	on_tool(command_tool_name);

	const outcome = await on_command(args, signal);
	display.exit_code = outcome.exit_code;

	// A script gets the structured result; the model keeps the text below.
	if (outcome.command_output && capture)
		capture(outcome.command_output);

	const text =
		context || full_text
			? (outcome.unpaged_text ?? outcome.text)
			: outcome.text;

	return tool_result(call, text, outcome.is_error);
}
