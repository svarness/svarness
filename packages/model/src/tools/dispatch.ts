import type {
	ImageContent,
	Tool,
	ToolCall,
	ToolResultMessage,
} from '@svarness/ai';
import {
	max_extension_output_chars,
	max_output_chars,
	type ExtraTool,
	type JsonValue,
	type ReplyInput,
	type ScriptMetrics,
	type ScriptTrace,
	type ToolDisplay,
	type WorkspaceTools,
} from '@svarness/domain';
import {
	read_receipt,
	type AgentContext,
} from '../context/agent/context.ts';
import { change_tools, run_change_call } from './change.ts';
import {
	command_output_schema,
	command_preview,
	command_tool,
	command_tool_name,
	run_command_call,
} from './command.ts';
import {
	context_search_schema,
	context_tools,
	run_context,
} from './context.ts';
import { docs_tool_name, docs_tools, run_docs } from './docs.ts';
import {
	declared,
	extra_tool_definitions,
	run_extra,
	scriptable,
} from './extra.ts';
import { after_hook, before_hook } from './hooks.ts';
import {
	recall_tool_name,
	recall_tools,
	run_recall,
} from './recall.ts';
import { bounded_text, tool_result, type ToolRun } from './result.ts';
import {
	run_task_call,
	task_output_schema,
	task_tool_names,
	task_tools,
} from './task.ts';
import { run_view, view_tools } from './view.ts';
import {
	run_widget,
	widget_tool_names,
	widget_tools,
} from './widget.ts';
import {
	list_output_schema,
	run_tool,
	workspace_tools,
} from './workspace.ts';

type ToolGroup = {
	on: (
		input: ReplyInput,
		tools?: WorkspaceTools,
		docs_dir?: string,
	) => boolean;
	tools: (
		input: Pick<ReplyInput, 'widgets' | 'extra_tools' | 'on_task'>,
	) => Tool[];
};

const tool_groups: readonly ToolGroup[] = [
	{
		on: (_, tools) => Boolean(tools),
		tools: ({ extra_tools, on_task }) =>
			workspace_tools(
				extra_tools?.some(scriptable),
				Boolean(on_task),
			),
	},
	{
		on: (input) => Boolean(input.on_change),
		tools: () => change_tools,
	},
	{
		on: (input) => Boolean(input.on_command),
		tools: () => [command_tool],
	},
	{
		on: (input) => Boolean(input.on_task),
		tools: () => task_tools,
	},
	{
		on: (input) => Boolean(input.context),
		tools: () => context_tools,
	},
	{
		on: (input) => Boolean(input.widgets),
		tools: ({ widgets }) => widget_tools(widgets?.sources ?? []),
	},
	{ on: (input) => Boolean(input.views), tools: () => view_tools },
	{ on: (input) => Boolean(input.recall), tools: () => recall_tools },
	{
		on: (_, _tools, docs_dir) => Boolean(docs_dir),
		tools: () => docs_tools,
	},
];

export const built_in_tool_names: readonly string[] =
	tool_groups.flatMap((group) =>
		group.tools({}).map((tool) => tool.name),
	);

function own_tools(
	input: ReplyInput,
	tools?: WorkspaceTools,
	docs_dir?: string,
): Tool[] {
	return tool_groups.flatMap((group) =>
		group.on(input, tools, docs_dir) ? group.tools(input) : [],
	);
}

export function offered_tools(
	input: ReplyInput,
	tools?: WorkspaceTools,
	docs_dir?: string,
): Tool[] {
	const own = own_tools(input, tools, docs_dir);

	return [
		...own,
		...extra_tool_definitions(input.extra_tools ?? [], own),
	];
}

const text_schema = { type: 'string' };

// Scripts call these paths. Model declarations and hooks use registered names.
const built_in_scripts = new Map<
	string,
	Pick<ExtraTool, 'script_path' | 'outputSchema' | 'group'>
>([
	[
		'read',
		{ script_path: 'workspace.read', outputSchema: text_schema },
	],
	[
		'list',
		{
			script_path: 'workspace.list',
			outputSchema: list_output_schema,
		},
	],
	...change_tools.map(
		({ name }) =>
			[
				name,
				{
					script_path: 'workspace.' + name,
					outputSchema: text_schema,
				},
			] as const,
	),
	[
		command_tool_name,
		{ script_path: 'shell.run', outputSchema: command_output_schema },
	],
	...Object.entries(task_tool_names).map(
		([action, name]) =>
			[
				name,
				{
					script_path: 'shell.' + action,
					outputSchema: task_output_schema,
				},
			] as const,
	),
	[
		'context_search',
		{
			script_path: 'context.search',
			outputSchema: context_search_schema,
		},
	],
	[
		'context_get',
		{ script_path: 'context.get', outputSchema: text_schema },
	],
]);

function script_tools(
	input: CallInput,
	tools: WorkspaceTools,
	images: ImageContent[],
): ExtraTool[] {
	// Declare script-only extensions in this scope, never on the model request.
	const scope: ReplyInput = {
		messages: [],
		on_event() {},
		signal: input.signal,
		hooks: input.hooks,
		context: input.context,
		on_change: input.on_change,
		on_command: input.on_command,
		on_task: input.on_task,
		extra_tools: input.extra_tools?.flatMap((tool) =>
			scriptable(tool)
				? [{ ...tool, codemode: 'also' as const }]
				: [],
		),
	};

	const available: ExtraTool[] = [];

	for (const { name, description, parameters } of offered_tools(
		scope,
		tools,
	)) {
		if (name === 'codemode') continue;

		const source =
			built_in_scripts.get(name) ??
			scope.extra_tools?.find((tool) => tool.name === name);

		const definition: ExtraTool = {
			name,
			description,
			parameters: { ...parameters },
			script_path: source?.script_path,
			group: source?.group,
			outputSchema:
				name === command_tool_name && input.on_task
					? { anyOf: [command_output_schema, task_output_schema] }
					: source?.outputSchema,
			async run(args, signal) {
				const run = await run_call(
					{
						type: 'toolCall',
						id: crypto.randomUUID(),
						name,
						arguments: args,
					},
					{
						...scope,
						agent: input.agent,
						signal,
						full_text: true,
						script: true,
					},
					() => signal.throwIfAborted(),
					tools,
				);

				const { result, receipt } = run;

				if (receipt?.type === 'skill') input.on_event(receipt);

				const shown = result.content.filter(
					(block) => block.type === 'image',
				);

				images.push(...shown);

				return {
					text: tool_result_text(result),
					// A nonzero process exit is usable data. A blocked call, a runner
					// failure or a hook replacing the output has no process data.
					is_error:
						result.isError &&
						!(name === command_tool_name && run.data !== undefined),
					images: shown.map(({ data, mimeType }) => ({
						data,
						mime: mimeType,
					})),
					data: run.data,
				};
			},
		};

		available.push(definition);
	}

	return available;
}

// A script gets JSON or text. The model sees the images its tools returned, as it
// would after calling them directly.
async function run_script(
	call: ToolCall,
	input: CallInput,
	on_tool: (name: string) => void,
	tools: WorkspaceTools,
) {
	const { signal, trace_script } = input;
	const images: ImageContent[] = [];

	const result = await run_tool(tools, call, signal, on_tool, {
		extra_tools: script_tools(input, tools, images),
		trace_script,
	});

	return { ...result, content: [...result.content, ...images] };
}

type CallInput = ReplyInput & {
	agent?: AgentContext;
	full_text?: boolean;
	script?: boolean;
};

function dispatch(
	call: ToolCall,
	input: CallInput & { capture?: (data: JsonValue) => void },
	on_tool: (name: string) => void,
	display: ToolDisplay,
	tools?: WorkspaceTools,
	docs_dir?: string,
) {
	const {
		on_change,
		on_command,
		on_task,
		capture,
		context,
		widgets,
		views,
		recall,
		signal,
	} = input;

	if (docs_dir && call.name === docs_tool_name)
		return run_docs(call, docs_dir, on_tool);

	if (recall && call.name === recall_tool_name)
		return run_recall(call, recall, on_tool);

	if (views && call.name === 'create_view')
		return run_view(call, views, on_tool);

	if (widgets && widget_tool_names.has(call.name))
		return run_widget(call, widgets, on_tool);

	if (
		on_change &&
		change_tools.some((tool) => tool.name === call.name)
	)
		return run_change_call(
			call,
			(request) => on_change(request, signal),
			on_tool,
		);

	if (on_command && call.name === command_tool_name)
		return run_command_call(
			call,
			on_command,
			input,
			display,
			on_tool,
			capture,
		);

	if (on_task) {
		const tool = task_tools.find((t) => t.name === call.name);

		if (tool)
			return run_task_call(
				tool,
				call,
				on_task,
				input,
				display,
				on_tool,
			);
	}

	if (context && context_tools.some((t) => t.name === call.name))
		return run_context(
			call,
			context,
			on_tool,
			input.full_text,
			capture,
		);

	if (tools && call.name === 'codemode')
		return run_script(call, input, on_tool, tools);

	if (tools)
		return run_tool(tools, call, signal, on_tool, undefined, capture);

	return tool_result(call, 'No workspace tools available.', true);
}

export function tool_result_text(result: ToolResultMessage) {
	return result.content
		.flatMap((block) => (block.type === 'text' ? [block.text] : []))
		.join('\n');
}

async function hooked(
	call: ToolCall,
	input: Pick<ReplyInput, 'hooks' | 'signal'>,
	run: () => ToolRun | Promise<ToolRun>,
): Promise<ToolRun> {
	if (!input.hooks || call.argumentsError !== undefined) return run();
	const seen = { name: call.name, input: call.arguments ?? {} };

	const reason = await before_hook(seen, input);

	if (reason !== undefined)
		return { result: tool_result(call, reason, true) };
	const ran = await run();
	const { result } = ran;

	const replaced = await after_hook(
		seen,
		{ text: tool_result_text(result), is_error: result.isError },
		input,
	);

	if (replaced === undefined) return ran;

	// A hook that rewrites the text decides what the model reads, and what a
	// script gets back: data it could not see stays behind with the tool.
	return {
		result: {
			...result,
			content: [
				{ type: 'text', text: replaced },
				...result.content.filter((block) => block.type !== 'text'),
			],
		},
	};
}

type MetricsSink = { metrics?: ScriptMetrics };

// The script's trace reports its metrics before it returns, so the tool record
// can carry them. The call stays a function, and tracing child calls is
// unchanged for callers that ignore the property.
function traced(
	trace_script: NonNullable<ReplyInput['trace_script']>,
	sink: MetricsSink,
): NonNullable<ReplyInput['trace_script']> {
	return (parent_call_id) => {
		const trace = trace_script(parent_call_id);
		const report: ScriptTrace = (name) => trace?.(name);

		report.metrics = (metrics) => {
			sink.metrics = metrics;
		};

		return report;
	};
}

export async function run_call(
	call: ToolCall,
	input: CallInput,
	on_tool: (name: string) => void,
	tools?: WorkspaceTools,
	docs_dir?: string,
) {
	const display: ToolDisplay = {};
	const sink: MetricsSink = {};

	const traced_input =
		call.name === 'codemode' && input.trace_script
			? {
					...input,
					trace_script: traced(input.trace_script, sink),
				}
			: input;

	const extra =
		input.extra_tools?.length &&
		!own_tools(input, tools, docs_dir).some(
			(t) => t.name === call.name,
		) &&
		input.extra_tools.find(
			(t) => t.name === call.name && declared(t),
		);

	const run = await hooked(call, input, async () => {
		if (extra)
			return run_extra(call, extra, input.signal, on_tool, display);

		let data: JsonValue | undefined;

		const capture = (value: JsonValue) => {
			data = value;
		};

		const result = await dispatch(
			call,
			input.script ? { ...traced_input, capture } : traced_input,
			on_tool,
			display,
			tools,
			docs_dir,
		);

		return { result, data };
	});

	const { result } = run;

	// Store only the text left by result hooks, never the unmasked original.
	const block = result.content[0];

	if (
		!input.full_text &&
		!input.signal.aborted &&
		block?.type === 'text'
	) {
		if (extra || call.name === 'codemode')
			block.text = bounded_text(
				call.name,
				block.text,
				input.context,
				extra ? max_extension_output_chars : max_output_chars,
			);
		else if (
			input.context &&
			(call.name === command_tool_name ||
				task_tools.some((tool) => tool.name === call.name))
		)
			block.text = command_preview(
				call.name,
				block.text,
				input.context,
			);
	}

	const receipt = read_receipt(call, result.isError, input.agent);

	return {
		result,
		display,
		data: run.data,
		metrics: sink.metrics,
		receipt,
	};
}
