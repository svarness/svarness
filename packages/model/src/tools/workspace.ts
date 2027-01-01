import type { ToolCall } from '@svarness/ai';
import { ToolFailure } from '@svarness/core';
import {
	image_mime,
	list_entries,
	read_page_bytes,
	read_page_lines,
	workspace_page,
	type Classify,
	type JsonValue,
	type ReadOptions,
	type ReplyInput,
	type SelectTool,
	type WorkspaceTools,
} from '@svarness/domain';
import * as v from 'valibot';
import { define_tool, path_field } from './definition.ts';
import { scriptable } from './extra.ts';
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

export function workspace_tools({
	extra_tools,
	on_command,
	on_task,
}: Pick<ReplyInput, 'extra_tools' | 'on_command' | 'on_task'> = {}) {
	const shell = on_command
		? ' await tools.shell.run({command}) returns {output,exit_code,timed_out,truncated} even for nonzero exits.'
		: '';

	const background = on_task
		? ' A transferred run returns a task instead. Use tools.shell.start({command,wake}), tools.shell.status({id}) or tools.shell.cancel({id}) for background tasks.'
		: '';

	const extra = extra_tools?.some(scriptable)
		? ' For extension tools, return await search_tools("keyword") for matching paths or inspect ALL_TOOLS. Use the returned path under tools.'
		: '';

	return [
		...file_tools,
		define_tool(
			'codemode',
			`Run an async JavaScript body. For one small result call its tool directly. For batches or logs, filter locally and return only the answer. await tools.workspace.read({path}) returns text; await tools.workspace.list({path}) returns {entries:[{name,directory}],truncated}.${shell}${background} Tools may have side effects. Failures reject. For independent reads, await gather(tools.workspace.read, paths.map(path=>({path}))) returns ordered {ok,value} or {ok:false,error}.${extra} For arguments, return await describe_tool(path). For workspace tools, return await api('@workspace'). Return a value, text(value), or store(key,value) and load(key) in this session.`,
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
	if (call.argumentsError !== undefined) return;
	const args = call.arguments;

	if (!args || Array.isArray(args) || !v.is(v.object({}), args))
		return;

	if (field === 'path') {
		if (call.name === 'read' || call.name === 'list')
			return workspace_page(call.name, args)?.path;

		return;
	}

	if (Object.keys(args).length !== 1) return;
	const { code } = args;

	if (typeof code === 'string' && code.trim() && !code.includes('\0'))
		return code;
}

function tool_selector(classify: Classify): SelectTool {
	return async (query, tools, signal) => {
		const criteria: Record<string, string> = {};
		for (const { name, description } of tools)
			criteria[name] = description ?? name;
		criteria.NONE = 'No available tool directly matches the request.';

		const result = await classify({
			state: { query },
			questions: {
				tool: {
					type: 'choice',
					instructions:
						'Which tool directly performs the requested operation? Choose NONE if no tool fits.',
					criteria,
				},
			},
			signal,
		});

		if (
			result?.tool?.type === 'choice' &&
			result.tool.choice !== 'NONE'
		)
			return result.tool.choice;
	};
}

export async function run_tool(
	tools: WorkspaceTools,
	call: ToolCall,
	signal: AbortSignal,
	on_tool?: (name: string) => void,
	script?: Pick<
		ReplyInput,
		'extra_tools' | 'trace_script' | 'classify'
	>,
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
						script?.classify
							? { select_tool: tool_selector(script.classify) }
							: undefined,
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
