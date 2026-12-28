import type {
	ExtensionJsonObject,
	ExtensionTool,
	ExtensionToolResult,
} from 'svarness';
import * as v from 'valibot';
import type {
	CallToolResult,
	McpConnection,
	Tool,
} from './client.ts';
import { error_text, json_object, json_value } from './config.ts';

function tool_result({
	content,
	structuredContent: structured_content,
	isError: is_error,
}: CallToolResult): ExtensionToolResult {
	const text: string[] = [];
	const images: { data: string; mime: string }[] = [];

	for (const block of content) {
		switch (block.type) {
			case 'text':
				text.push(block.text ?? '');
				break;
			case 'image':
				if (block.data !== undefined && block.mimeType !== undefined)
					images.push({ data: block.data, mime: block.mimeType });
				break;
			case 'audio':
				text.push(`[audio ${block.mimeType} omitted]`);
				break;
			case 'resource_link':
				text.push(`${block.name}: ${block.uri}`);
				break;
			case 'resource': {
				const resource = block.resource;

				if (!resource) break;

				if (resource.text !== undefined) text.push(resource.text);
				else if (
					resource.blob !== undefined &&
					resource.mimeType?.startsWith('image/')
				)
					images.push({
						data: resource.blob,
						mime: resource.mimeType,
					});
				else
					text.push(
						`[binary resource ${resource.uri} (${resource.mimeType ?? 'unknown type'}) omitted]`,
					);
				break;
			}

			default:
				text.push(`[unsupported MCP content ${block.type}]`);
		}
	}

	if (!content.length)
		text.push(
			structured_content === undefined
				? '(the tool returned nothing)'
				: JSON.stringify(structured_content, null, 2),
		);

	const out: ExtensionToolResult = { text: text.join('\n') };

	if (images.length) out.images = images;

	if (is_error) out.is_error = true;
	else if (structured_content !== undefined) {
		const data = v.safeParse(json_value, structured_content);

		if (data.success) out.data = data.output;
	}

	return out;
}

function parameters_of({
	inputSchema: input_schema,
}: Tool): ExtensionJsonObject {
	const { properties = {} } = input_schema;

	const parsed = v.safeParse(json_object, {
		...input_schema,
		type: input_schema.type ?? 'object',
		properties,
	});

	return parsed.success
		? parsed.output
		: { type: 'object', properties: {} };
}

function output_schema_of(
	tool: Tool,
): ExtensionJsonObject | undefined {
	if (!tool.outputSchema) return;

	const parsed = v.safeParse(json_object, tool.outputSchema);

	return parsed.success ? parsed.output : undefined;
}

export function mcp_tool(
	client: Pick<McpConnection, 'call_tool'>,
	tool: Tool,
	name: string,
	server: string,
): ExtensionTool {
	const output_schema = output_schema_of(tool);

	return {
		name,
		description: `${tool.description ?? tool.title ?? tool.name} (MCP server ${server}).`,
		parameters: parameters_of(tool),
		...(output_schema ? { outputSchema: output_schema } : {}),
		async run(args, signal): Promise<ExtensionToolResult> {
			try {
				const result = await client.call_tool(tool.name, args, {
					signal,
				});

				return tool_result(result);
			} catch (error) {
				return {
					text: `MCP ${server} ${tool.name} failed: ${error_text(error)}`,
					is_error: true,
				};
			}
		},
	};
}
