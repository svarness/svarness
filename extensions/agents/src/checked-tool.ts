import type {
	ExtensionTool as ExtraTool,
	ExtensionToolResult as ExtraToolResult,
	ExtensionJsonObject as JsonObject,
} from 'svarness';
import * as v from 'valibot';

export const error_text = (cause: unknown) =>
	cause instanceof Error ? cause.message : String(cause);

const tool_error = (text: string): ExtraToolResult => ({
	text,
	is_error: true,
});

export function checked_tool<
	S extends v.GenericSchema<unknown, object>,
>(
	name: string,
	description: string,
	parameters: JsonObject,
	schema: S,
	run: (
		args: v.InferOutput<S>,
		signal: AbortSignal,
		call_id?: string,
	) => Promise<string> | string,
): ExtraTool {
	return {
		name,
		inherit: false,
		description,
		parameters: {
			type: 'object',
			additionalProperties: false,
			...parameters,
		},
		async run(args, signal, call_id) {
			const parsed = v.safeParse(schema, args);

			if (!parsed.success)
				return tool_error(
					`Invalid ${name} arguments: ${v.summarize(parsed.issues)}`,
				);

			try {
				return { text: await run(parsed.output, signal, call_id) };
			} catch (thrown) {
				return tool_error(error_text(thrown));
			}
		},
	};
}

export const string_parameter = (description: string) => ({
	type: 'string',
	description,
});
