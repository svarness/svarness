import type { ToolCall } from '@svarness/ai';
import {
	max_widget_arg_chars,
	type WidgetPort,
	type WidgetSourceInfo,
} from '@svarness/domain';
import { define_tool } from './definition.ts';
import { invalid_args, tool_error, tool_result } from './result.ts';

const name_limit = 64;
const max_args = 8;

function describe_source({
	name,
	description,
	args,
}: WidgetSourceInfo) {
	const shown = Object.entries(args).map(
		([key, arg]) =>
			`${key}${arg.required ? '' : '?'}: ${arg.description}`,
	);

	return `- ${name}(${shown.join('; ')}): ${description}`;
}

const id_field = {
	id: { type: 'integer', description: 'Widget id.' },
};

export function widget_tools(sources: readonly WidgetSourceInfo[]) {
	return [
		define_tool(
			'watch',
			'Start a live widget in your reply. It keeps updating as its source changes and stays live after your reply ends, until the user stops it. The user can pin it with the pin control in its header or Ctrl+P, so do not tell them to type /pin. You can read its current value later with read_widget instead of running a tool again. Returns the widget id and current value. Sources:\n' +
				sources.map(describe_source).join('\n'),
			{
				source: {
					type: 'string',
					enum: sources.map((s) => s.name),
					description: 'Source name.',
				},
				args: {
					type: 'object',
					description:
						'Source arguments as string values. Use {} when the source takes none.',
					additionalProperties: { type: 'string' },
				},
			},
			['source', 'args'],
		),
		define_tool(
			'read_widget',
			'Read the current value of a live widget, with how long ago it last changed.',
			id_field,
			['id'],
		),
		define_tool(
			'pin',
			'Move a live widget out of your reply into the pinned area beside the conversation, where it stays visible while the user scrolls. Pin what the user will want to keep watching. The user can also pin any live widget themselves.',
			id_field,
			['id'],
		),
		define_tool(
			'unwatch',
			'Stop a live widget. It stays in the reply, ended, and leaves the pinned area. Use it only when the user asks to stop a widget or you started one by mistake; never unwatch a widget you just offered, because the user may want to pin it.',
			id_field,
			['id'],
		),
	];
}

export const widget_tool_names = new Set<string>(
	widget_tools([]).map((tool) => tool.name),
);

function clean(text: string) {
	return (
		!text.includes('\0') && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)
	);
}

export async function run_widget(
	call: ToolCall,
	widgets: WidgetPort,
	on_tool?: (name: string) => void,
) {
	const args = call.arguments;

	if (call.argumentsError !== undefined || !args)
		return invalid_args(call);
	const keys = Object.keys(args);

	try {
		if (call.name === 'watch') {
			const { source, args: source_args } = args;

			if (
				keys.length !== 2 ||
				typeof source !== 'string' ||
				!source ||
				source.length > name_limit ||
				!source_args ||
				typeof source_args !== 'object' ||
				Array.isArray(source_args)
			)
				return invalid_args(
					call,
					'expected source and an args object',
				);
			const entries = Object.entries(source_args as object);

			if (
				entries.length > max_args ||
				!entries.every(
					([key, value]) =>
						/^\w{1,64}$/.test(key) &&
						typeof value === 'string' &&
						value.length <= max_widget_arg_chars &&
						clean(value),
				)
			)
				return invalid_args(
					call,
					'args must be a few string values without control characters',
				);

			if (!widgets.sources.some((s) => s.name === source))
				return tool_result(
					call,
					`Unknown source "${source.slice(0, name_limit)}". Available: ${widgets.sources.map((s) => s.name).join(', ')}.`,
					true,
				);
			on_tool?.(call.name);

			return tool_result(
				call,
				await widgets.watch(source, Object.fromEntries(entries)),
			);
		}

		const { id } = args;

		if (
			keys.length !== 1 ||
			typeof id !== 'number' ||
			!Number.isSafeInteger(id) ||
			id < 1
		)
			return invalid_args(call, 'expected one positive integer id');
		on_tool?.(call.name);

		let text: string;

		if (call.name === 'read_widget') text = widgets.read(id);
		else if (call.name === 'pin') text = widgets.pin(id);
		else text = widgets.unwatch(id);

		return tool_result(call, text);
	} catch (error) {
		return tool_error(call, error);
	}
}
