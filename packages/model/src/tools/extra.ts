import {
	validate_tool_arguments,
	type Tool,
	type ToolCall,
} from '@svarness/ai';
import type {
	ExtraTool,
	JsonObject,
	JsonValue,
	ToolDisplay,
} from '@svarness/domain';
import { isDeepStrictEqual } from 'node:util';
import {
	invalid_args,
	tool_error,
	tool_result,
	type ToolRun,
} from './result.ts';

const image_limit = 7_000_000;

export const declared = (tool: ExtraTool) => tool.codemode !== 'only';

export const scriptable = (tool: ExtraTool) =>
	tool.codemode !== undefined;

export const extra_tool_definitions = (
	tools: readonly ExtraTool[],
	taken: readonly Tool[],
): Tool[] =>
	tools
		.filter(declared)
		.flatMap(({ name, description, parameters }) =>
			taken.some((other) => other.name === name)
				? []
				: [{ name, description, parameters }],
		);

// A tool's structured data for a script, or why it was dropped.
type CheckedData = { data?: JsonValue; problem?: string };

// A script trusts `data` to have the shape the tool promised. Data that
// breaks its own schema still leaves the text, which the tool stands behind.
function checked_data(
	tool: ExtraTool,
	data: JsonValue | undefined,
): CheckedData {
	if (data === undefined) return {};

	const schema = tool.outputSchema;

	if (schema === undefined) return { data };

	try {
		const validated = validate_tool_arguments(
			{
				name: tool.name,
				description: tool.description,
				parameters: schema,
			},
			{
				type: 'toolCall',
				id: tool.name,
				name: tool.name,
				// SAFETY: the schema decides what is valid; the call only
				// carries the value, which may be any JSON.
				arguments: data as JsonObject,
			},
		);

		// Input validation can coerce e.g. 42 to '42'. Never present the
		// unconverted value to a script as if it matched the declared output.
		if (isDeepStrictEqual(validated, data)) return { data };
	} catch {
		// The textual result is still available if validation fails.
	}

	return {
		problem:
			"[structured data dropped: it does not match the tool's outputSchema]",
	};
}

export async function run_extra(
	call: ToolCall,
	tool: ExtraTool,
	signal: AbortSignal,
	on_tool: (name: string) => void,
	display: ToolDisplay,
): Promise<ToolRun> {
	if (tool.label?.trim()) display.label = tool.label;

	if (tool.expandable !== undefined)
		display.expandable = tool.expandable;

	if (call.argumentsError !== undefined || !call.arguments)
		return { result: invalid_args(call) };
	on_tool(call.name);

	try {
		const { text, is_error, images, data } = await tool.run(
			call.arguments,
			signal,
			call.id,
		);

		const sent = (images ?? []).filter(
			(image) => image.data.length <= image_limit,
		);

		const left_out = (images?.length ?? 0) - sent.length;
		const structured = checked_data(tool, data);

		const notes = [
			left_out > 0
				? `[${left_out} image${left_out === 1 ? '' : 's'} too large to send]`
				: '',
			structured.problem ?? '',
		].filter(Boolean);

		const shown = notes.length
			? `${text}\n${notes.join('\n')}`
			: text;

		return {
			result: tool_result(call, shown, !!is_error, sent),
			data: structured.data,
		};
	} catch (error) {
		return { result: tool_error(call, error) };
	}
}
