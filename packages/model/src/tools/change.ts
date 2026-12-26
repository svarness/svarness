import type { ToolCall } from '@svarness/ai';
import type { ReplyInput } from '@svarness/domain';
import * as v from 'valibot';
import { define_tool, path_field } from './definition.ts';
import { tool_result } from './result.ts';

const change_path = v.pipe(v.string(), v.regex(/\S/));

const edit_pair = {
	old_text: v.pipe(v.string(), v.nonEmpty()),
	new_text: v.string(),
};

const edit_schema = v.union([
	v.strictObject({ path: change_path, ...edit_pair }),
	v.strictObject({
		path: change_path,
		edits: v.pipe(v.array(v.strictObject(edit_pair)), v.nonEmpty()),
	}),
]);

const write_schema = v.strictObject({
	path: change_path,
	contents: v.string(),
});

const edit_fields = {
	old_text: {
		type: 'string',
		description: 'Unique text to replace.',
	},
	new_text: { type: 'string', description: 'Replacement text.' },
};

export const change_tools = [
	define_tool(
		'edit_file',
		'Replace text in one existing UTF-8 file. Supply edits or a single old_text/new_text pair. Each old_text must uniquely match the original, without overlaps. All replacements apply together or none do.',
		{
			path: path_field,
			...edit_fields,
			edits: {
				type: 'array',
				minItems: 1,
				items: {
					type: 'object',
					properties: edit_fields,
					required: Object.keys(edit_fields),
					additionalProperties: false,
				},
			},
		},
		['path'],
	),
	define_tool(
		'write_file',
		'Create a UTF-8 file, or replace an existing file with complete new contents. Missing parent folders are created.',
		{
			path: path_field,
			contents: {
				type: 'string',
				description: 'Complete file contents, not a diff.',
			},
		},
		['path', 'contents'],
	),
] satisfies { name: 'edit_file' | 'write_file' }[];

export async function run_change_call(
	call: ToolCall,
	on_change: NonNullable<ReplyInput['on_change']>,
	on_tool?: (name: string) => void,
) {
	const editing = call.name === 'edit_file';

	const parsed = v.safeParse(
		editing ? edit_schema : write_schema,
		call.arguments,
	);

	if (call.argumentsError !== undefined || !parsed.success)
		return tool_result(
			call,
			editing
				? 'Expected path and either edits (a non-empty array of old_text/new_text pairs) or one old_text/new_text pair.'
				: 'Expected path and contents strings.',
			true,
		);
	on_tool?.(call.name);
	const outcome = await on_change(parsed.output);

	return tool_result(call, outcome.text, outcome.is_error);
}
