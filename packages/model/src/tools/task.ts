import {
	validate_tool_arguments,
	type Tool,
	type ToolCall,
} from '@svarness/ai';
import type {
	HookedCall,
	JsonObject,
	JsonValue,
	ReplyInput,
	ShellTask,
	ShellTaskRequest,
	ToolDisplay,
} from '@svarness/domain';
import {
	command_fields,
	command_output_schema,
	command_result_text,
	command_tool_name,
	parse_command,
} from './command.ts';
import { define_tool } from './definition.ts';
import { after_hook, before_hook } from './hooks.ts';
import { invalid_args, tool_result } from './result.ts';

export const task_tool_names = {
	start: 'start_task',
	status: 'task_status',
	cancel: 'cancel_task',
} as const;

const task_id = {
	id: { type: 'string', description: 'The shell task ID.' },
};

export const task_tools = [
	define_tool(
		task_tool_names.start,
		'Run a shell command in the background in the workspace. Returns a task ID immediately. Use task_status for output and cancel_task to stop it.',
		{
			...command_fields,
			wake: {
				type: 'boolean',
				description: 'Wake this conversation when the task finishes.',
			},
		},
		['command'],
	),
	define_tool(
		task_tool_names.status,
		'Read a shell task’s status, output so far and exit result without waiting.',
		task_id,
		['id'],
	),
	define_tool(
		task_tool_names.cancel,
		'Stop a background shell task and return its status and output.',
		task_id,
		['id'],
	),
];

const { output, exit_code, full_output_path, full_output_error } =
	command_output_schema.properties;

export const task_output_schema = {
	type: 'object',
	properties: {
		...task_id,
		command: command_fields.command,
		cwd: { type: 'string' },
		status: { type: 'string' },
		started_at: { type: 'integer' },
		ended_at: { type: 'integer' },
		output,
		exit_code,
		error: { type: 'string' },
		wake: { type: 'boolean' },
		full_output_path,
		full_output_error,
		bang: { type: 'string' },
	} satisfies Record<keyof ShellTask, JsonObject>,
	required: [
		'id',
		'command',
		'cwd',
		'status',
		'started_at',
		'output',
		'wake',
	],
} as const;

function task_request(
	tool: Tool,
	call: ToolCall,
): ShellTaskRequest | undefined {
	if (tool.name === task_tool_names.start) {
		const args = parse_command(tool, call);

		if (args) return { ...args, action: 'start' };

		return;
	}

	try {
		const { id }: { id: string } = validate_tool_arguments(
			tool,
			call,
		);

		return {
			action:
				tool.name === task_tool_names.status ? 'status' : 'cancel',
			id,
		};
	} catch {
		return undefined;
	}
}

export async function run_task_call(
	tool: Tool,
	call: ToolCall,
	on_task: NonNullable<ReplyInput['on_task']>,
	input: ReplyInput & {
		full_text?: boolean;
		capture?: (data: JsonValue) => void;
	},
	display: ToolDisplay,
	on_tool: (name: string) => void,
) {
	const request = task_request(tool, call);

	if (!request)
		return invalid_args(
			call,
			tool.name === task_tool_names.start
				? 'expected a command string, optional positive timeout_seconds and optional boolean wake'
				: 'expected a task id string',
		);

	// A background launch is still a command. Check its validated shell
	// arguments, not the task options, against existing command policies.
	let shell: HookedCall | undefined;

	if (request.action === 'start') {
		const { command, timeout_seconds } = request;
		shell = {
			name: command_tool_name,
			input: {
				command,
				...(timeout_seconds !== undefined && { timeout_seconds }),
			},
		};

		const reason = await before_hook(shell, input);

		if (reason !== undefined) return tool_result(call, reason, true);
	}

	on_tool(call.name);
	const outcome = await on_task(request, input.signal);
	const text = command_result_text(outcome, input);
	display.exit_code = outcome.task
		? outcome.task.exit_code
		: outcome.exit_code;

	// A later status or cancellation can expose the same output as the launch.
	// Never pass raw structured data alongside text replaced by a command hook.
	if (!shell && outcome.task)
		shell = {
			name: command_tool_name,
			input: { command: outcome.task.command },
		};

	if (shell) {
		const replaced = await after_hook(
			shell,
			{ text, is_error: outcome.is_error },
			input,
		);

		if (replaced !== undefined)
			return tool_result(call, replaced, outcome.is_error);
	}

	if (outcome.task) input.capture?.(outcome.task);

	return tool_result(call, text, outcome.is_error);
}
