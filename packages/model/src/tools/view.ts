import type { ToolCall } from '@svarness/ai';
import {
	max_script_chars,
	max_view_name_chars,
	view_name_problem,
	type ViewPort,
} from '@svarness/domain';
import { define_tool } from './definition.ts';
import { invalid_args, tool_error, tool_result } from './result.ts';

const view_fields = {
	name: {
		type: 'string',
		description: `Short title, at most ${max_view_name_chars} letters, digits, spaces, dots, dashes or underscores.`,
	},
	script: {
		type: 'string',
		description: `Codemode async function body that gathers data and returns a JSON view tree, at most ${max_script_chars} characters.`,
	},
};

export const view_tools = [
	define_tool(
		'create_view',
		'Show a structured view in your reply: the script runs in the read-only codemode sandbox (tools.workspace.read returns text, tools.workspace.list returns one string with an entry per line; no shell) and returns a JSON view tree (box, text, span, link, callout, chart, tree, progress). Returns what was shown, or why the script or view was rejected. Nothing is shown on a rejection, so fix it and call again.',
		view_fields,
		Object.keys(view_fields),
	),
];

function view_arguments(call: ToolCall) {
	const args = call.arguments;

	if (call.argumentsError !== undefined || !args)
		return 'the arguments were not valid JSON; send name and script as strings.';

	const extra = Object.keys(args).filter(
		(key) => !Object.hasOwn(view_fields, key),
	);

	if (extra.length)
		return `unknown argument ${extra.map((key) => `"${key}"`).join(', ')}; send only name and script.`;

	const { name, script } = args;

	if (typeof name !== 'string')
		return 'name is required and must be a string.';

	if (typeof script !== 'string')
		return 'script is required and must be a string.';

	const input = { name: name.trim(), script };

	for (const [key, value] of Object.entries(input))
		if (value.includes('\0'))
			return `${key} contains a NUL character.`;

	const problem = view_name_problem(input.name);

	if (problem) return problem;

	if (!script.trim()) return 'script is empty.';

	if (script.length > max_script_chars)
		return `script is ${script.length} characters; the limit is ${max_script_chars}.`;

	return input;
}

export async function run_view(
	call: ToolCall,
	views: ViewPort,
	on_tool?: (name: string) => void,
) {
	const args = view_arguments(call);

	if (typeof args === 'string')
		return invalid_args(call, `${args} Nothing was shown`);
	on_tool?.(call.name);

	try {
		const { name, script } = args;
		const outcome = await views.create(name, script);

		return tool_result(call, outcome.text, outcome.is_error);
	} catch (error) {
		return tool_error(call, error);
	}
}
