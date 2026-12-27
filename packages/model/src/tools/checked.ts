import { validate_tool_arguments } from '@svarness/ai';
import type { ExtraTool, JsonObject } from '@svarness/domain';

/** A tool that asked for it has each call checked against its JSON Schema before it runs. */
export function checked_tool(tool: ExtraTool): ExtraTool {
	if (!tool.checked) return tool;
	const { name, description, parameters } = tool;

	return {
		...tool,
		async run(args, signal, call_id) {
			let checked: JsonObject;

			try {
				checked = validate_tool_arguments(
					{ name, description, parameters },
					{
						type: 'toolCall',
						id: call_id ?? name,
						name,
						arguments: args,
					},
				);
			} catch (cause) {
				return {
					text:
						cause instanceof Error ? cause.message : String(cause),
					is_error: true,
				};
			}

			return tool.run(checked, signal, call_id);
		},
	};
}
