import type {
	ExtensionCheckedTool,
	ExtensionTool,
	ExtensionToolResult,
} from 'svarness';
import type { LspClientLike } from './client.ts';
import {
	check_files,
	default_wait_ms,
	summarize,
} from './diagnostics.ts';
import {
	format_hover,
	format_locations,
	format_symbols,
} from './format.ts';
import type { LspSession } from './session.ts';
import {
	diagnostics_data,
	diagnostics_output_schema,
} from './structured.ts';

const max_files = 50;
const max_wait_ms = 30_000;

const file_property = {
	type: 'string',
	minLength: 1,
	description:
		'File path relative to the workspace (including ../), absolute, or starting with ~/.',
} as const;

const position_properties = {
	file: file_property,
	line: {
		type: 'integer',
		minimum: 1,
		description: 'Line, starting at 1.',
	},
	character: {
		type: 'integer',
		minimum: 1,
		description: 'Column, starting at 1.',
	},
} as const;

const fail = (text: string): ExtensionToolResult => ({
	text,
	is_error: true,
});

/** The tools count from 1, as their results do; the protocol counts from 0. */
const position = (at: { line: number; character: number }) => ({
	line: at.line - 1,
	character: at.character - 1,
});

async function with_file(
	session: LspSession,
	path: string,
	act: (
		client: LspClientLike,
		uri: string,
		path: string,
	) => Promise<string>,
): Promise<ExtensionToolResult> {
	const used = await session.use(path, act);

	return used.ok ? { text: used.value } : fail(used.message);
}

export const lsp_tools = (session: LspSession): ExtensionTool[] => [
	diagnostics_tool(session),
	...navigation_tools(session),
];

const diagnostics_parameters = {
	type: 'object',
	properties: {
		files: {
			type: 'array',
			items: { type: 'string', minLength: 1 },
			minItems: 1,
			maxItems: max_files,
			description: `Files to check. ${file_property.description}`,
		},
		wait_ms: {
			type: 'number',
			minimum: 0,
			maximum: max_wait_ms,
			description: `Most ms to wait per file. Default ${default_wait_ms}.`,
		},
	},
	required: ['files'],
} as const;

const diagnostics_tool = (
	session: LspSession,
): ExtensionCheckedTool<typeof diagnostics_parameters> => ({
	name: 'lsp_diagnostics',
	codemode: 'also',
	description:
		'Language server diagnostics (errors, warnings) for one or more files. "no diagnostics" means the server sent an empty list for the current text. "validation incomplete" means nothing arrived in time and is not a pass.',
	parameters: diagnostics_parameters,
	outputSchema: diagnostics_output_schema,
	checked: true,
	async run({ files, wait_ms }, signal) {
		const checks = await check_files(session, files, wait_ms, signal);

		return {
			text: summarize(checks),
			is_error: checks.every((c) => c.status === 'failed'),
			data: diagnostics_data(checks),
		};
	},
});

const at_parameters = {
	type: 'object',
	properties: position_properties,
	required: ['file', 'line', 'character'],
} as const;

const references_parameters = {
	...at_parameters,
	properties: {
		...position_properties,
		include_declaration: {
			type: 'boolean',
			description: 'Include the declaration. Default true.',
		},
	},
} as const;

const symbols_parameters = {
	type: 'object',
	properties: { file: file_property },
	required: ['file'],
} as const;

const navigation_tools = (session: LspSession): ExtensionTool[] => [
	{
		name: 'lsp_hover',
		description:
			'Type and documentation of the symbol at a position, from the language server.',
		parameters: at_parameters,
		checked: true,
		run: ({ file, line, character }) =>
			with_file(session, file, async (client, uri) =>
				format_hover(
					await client.hover(uri, position({ line, character })),
				),
			),
	} satisfies ExtensionCheckedTool<typeof at_parameters>,
	{
		name: 'lsp_definition',
		description:
			'Where the symbol at a position is defined, as path:line:column.',
		parameters: at_parameters,
		checked: true,
		run: ({ file, line, character }) =>
			with_file(session, file, async (client, uri) =>
				format_locations(
					await client.definition(uri, position({ line, character })),
					'No definition found.',
				),
			),
	} satisfies ExtensionCheckedTool<typeof at_parameters>,
	{
		name: 'lsp_references',
		description:
			'Where the symbol at a position is used, as path:line:column.',
		parameters: references_parameters,
		checked: true,
		run: ({ file, line, character, include_declaration = true }) =>
			with_file(session, file, async (client, uri) =>
				format_locations(
					await client.references(
						uri,
						position({ line, character }),
						include_declaration,
					),
					'No references found.',
				),
			),
	} satisfies ExtensionCheckedTool<typeof references_parameters>,
	{
		name: 'lsp_document_symbols',
		description:
			'The functions, classes and variables of a file, from the language server.',
		parameters: symbols_parameters,
		checked: true,
		run: ({ file }) =>
			with_file(session, file, async (client, uri, path) =>
				format_symbols(path, await client.document_symbols(uri)),
			),
	} satisfies ExtensionCheckedTool<typeof symbols_parameters>,
];
