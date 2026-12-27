import type { ToolCall } from '@svarness/ai';
import { ToolFailure } from '@svarness/core';
import {
	list_entries,
	read_page_bytes,
	read_page_lines,
	type JsonValue,
	type ReadOptions,
	type ReplyInput,
	type WorkspaceTools,
} from '@svarness/domain';
import { image_mime } from '@svarness/rules';
import { define_tool, path_field } from './definition.ts';
import { tool_error, tool_result } from './result.ts';

const page_field = (description: string) => ({
	type: 'integer',
	minimum: 1,
	description,
});

const file_tools = [
	define_tool(
		'read',
		`Read a UTF-8 file or image. Text pages contain up to ${read_page_lines} lines or ${read_page_bytes / 1024} KiB. Continue with offset for more.`,
		{
			path: path_field,
			offset: page_field('First line, starting at 1.'),
			limit: page_field('Maximum number of lines.'),
		},
		['path'],
	),
	define_tool(
		'list',
		`List directory entries, including dotfiles, up to ${read_page_bytes / 1024} KiB. Defaults to the workspace root (.).`,
		{
			path: path_field,
			limit: page_field(
				`Maximum number of entries (default ${list_entries}).`,
			),
		},
	),
];

export function workspace_tools(extensions = false, tasks = false) {
	const background = tasks
		? ' A transferred run returns a task instead. Use tools.shell.start({command,wake}), tools.shell.status({id}) or tools.shell.cancel({id}) for background tasks.'
		: '';

	const extra = extensions
		? ' For extension tools, use the path from ALL_TOOLS, e.g. await tools.extensions.lookup(args).'
		: '';

	return [
		...file_tools,
		define_tool(
			'codemode',
			`Run an async JavaScript body. For one small result call its tool directly. For batches or logs, filter locally and return only the answer. await tools.workspace.read({path}) returns text; await tools.workspace.list({path}) returns {entries:[{name,directory}],truncated}. await tools.shell.run({command}) returns {output,exit_code,timed_out,truncated} even for nonzero exits.${background} Tools may have side effects. Failures reject. For independent reads, await gather(tools.workspace.read, paths.map(path=>({path}))) returns ordered {ok,value} or {ok:false,error}.${extra} Use await api('@workspace'), await search_tools(query) or await describe_tool('workspace.read') to discover paths and signatures. Return a value, text(value), or store(key,value) and load(key) in this session.`,
			{
				code: {
					type: 'string',
					description: 'Non-empty JavaScript function body.',
				},
			},
			['code'],
		),
	] satisfies { name: 'read' | 'list' | 'codemode' }[];
}

/** What a workspace script receives from list: its page and whether more remain. */
export const list_output_schema = {
	type: 'object',
	properties: {
		entries: {
			type: 'array',
			items: {
				type: 'object',
				properties: {
					name: { type: 'string' },
					directory: { type: 'boolean' },
				},
				required: ['name', 'directory'],
			},
		},
		truncated: { type: 'boolean' },
	},
	required: ['entries', 'truncated'],
} as const;

export function workspace_input(
	call: ToolCall,
	field: 'code' | 'path',
) {
	const args = call.arguments;

	if (
		call.argumentsError !== undefined ||
		!args ||
		typeof args !== 'object' ||
		Array.isArray(args)
	)
		return;

	for (const [key, value] of Object.entries(args)) {
		if (key === field) continue;

		if (
			field === 'code' ||
			(key !== 'limit' && !(call.name === 'read' && key === 'offset'))
		)
			return;

		if (
			typeof value !== 'number' ||
			!Number.isSafeInteger(value) ||
			value < 1
		)
			return;
	}

	if (!Object.hasOwn(args, field))
		return call.name === 'list' ? '.' : undefined;
	const input = args[field];

	if (
		typeof input === 'string' &&
		input.trim() &&
		!input.includes('\0')
	)
		return input;
}

export async function run_tool(
	tools: WorkspaceTools,
	call: ToolCall,
	signal: AbortSignal,
	on_tool?: (name: string) => void,
	script?: Pick<ReplyInput, 'extra_tools' | 'trace_script'>,
	capture?: (data: JsonValue) => void,
) {
	const { name } = call;

	if (name !== 'read' && name !== 'list' && name !== 'codemode')
		return tool_result(call, 'Unknown workspace tool.', true);
	const field = name === 'codemode' ? 'code' : 'path';
	const input = workspace_input(call, field);

	if (!input) {
		return tool_result(
			call,
			`Invalid ${name} arguments. Use a non-empty ${field} string${name === 'codemode' ? '' : ' and positive integer paging fields'}.`,
			true,
		);
	}

	on_tool?.(name);
	signal.throwIfAborted();

	try {
		if (name === 'read' && tools.read_image) {
			const image = await tools.read_image(input, signal, image_mime);
			signal.throwIfAborted();

			if (image)
				return tool_result(
					call,
					`Read image file [${image.mime}]`,
					false,
					[image],
				);
		}

		const { offset, limit } = call.arguments as ReadOptions;
		let output: string;
		let data: JsonValue | undefined;

		// A script reads the entries themselves; the model keeps the text.
		if (name === 'list' && capture && tools.listing) {
			const page = await tools.listing(input, signal, { limit });
			signal.throwIfAborted();
			output = page.text;
			data = { entries: page.entries, truncated: page.truncated };
		} else {
			output = await (name === 'codemode'
				? tools.codemode(
						input,
						signal,
						script?.extra_tools,
						script?.trace_script?.(call.id),
					)
				: tools[name](input, signal, { offset, limit }));
		}

		signal.throwIfAborted();

		if (typeof output !== 'string')
			return tool_result(call, 'Invalid tool output.', true);

		if (data !== undefined) capture?.(data);

		return tool_result(call, output);
	} catch (error) {
		signal.throwIfAborted();

		if (error instanceof ToolFailure && error.message)
			return tool_error(call, error);

		return tool_result(
			call,
			name === 'codemode'
				? 'Codemode failed. Check the snippet.'
				: `${name} failed. Check the path.`,
			true,
		);
	}
}
