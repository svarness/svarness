import type { ToolCall } from '@svarness/ai';
import {
	max_script_chars,
	max_template_bytes,
	max_view_name_chars,
	type ViewPort,
} from '@svarness/domain';
import { view_name_problem } from '@svarness/views';
import { define_tool } from './definition.ts';
import { invalid_args, tool_error, tool_result } from './result.ts';

const view_fields = {
	name: {
		type: 'string',
		description: `Short title, at most ${max_view_name_chars} letters, digits, spaces, dots, dashes or underscores.`,
	},
	template: {
		type: 'string',
		description: `Restricted Svelte template, at most ${max_template_bytes} bytes, that reads \`data\`.`,
	},
	script: {
		type: 'string',
		description: `Codemode async function body that returns the JSON data, at most ${max_script_chars} characters.`,
	},
};

export const view_tools = [
	define_tool(
		'create_view',
		'Show a small view in your reply: the script gathers data in the read-only codemode sandbox (tools.workspace.read returns text, tools.workspace.list returns one string with an entry per line; no shell) and returns JSON; the template lays it out with the allowed components. Returns what was shown, or why the template or script was rejected. Nothing is shown on a rejection, so fix it and call again.',
		view_fields,
		Object.keys(view_fields),
	),
];

function view_arguments(call: ToolCall) {
	const args = call.arguments;

	if (call.argumentsError !== undefined || !args)
		return 'the arguments were not valid JSON; send name, template and script as strings.';

	const extra = Object.keys(args).filter(
		(key) => !Object.hasOwn(view_fields, key),
	);

	if (extra.length)
		return `unknown argument ${extra.map((key) => `"${key}"`).join(', ')}; send only name, template and script.`;

	const { name, template, script } = args;

	if (typeof name !== 'string')
		return 'name is required and must be a string.';

	if (typeof template !== 'string')
		return 'template is required and must be a string.';

	if (typeof script !== 'string')
		return 'script is required and must be a string.';

	const input = { name: name.trim(), template, script };

	for (const [key, value] of Object.entries(input))
		if (value.includes('\0'))
			return `${key} contains a NUL character.`;

	const problem = view_name_problem(input.name);

	if (problem) return problem;
	const bytes = Buffer.byteLength(template);

	if (bytes > max_template_bytes)
		return `template is ${bytes} bytes; the limit is ${max_template_bytes}. Show less.`;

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
		const { name, template, script } = args;
		const outcome = await views.create(name, template, script);

		return tool_result(call, outcome.text, outcome.is_error);
	} catch (error) {
		return tool_error(call, error);
	}
}
