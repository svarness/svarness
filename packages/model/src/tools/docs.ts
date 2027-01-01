import type { ToolCall } from '@svarness/ai';
import { parse_doc } from '@svarness/domain';
import { markdown_sections } from '@svarness/markdown/sections';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import * as v from 'valibot';
import { define_tool } from './definition.ts';
import { search_guides } from './docs-search.ts';
import { invalid_args, tool_result } from './result.ts';

export const docs_tool_name = 'svarness_docs';

const extension_reference = {
	page: 'harness-api',
	title: 'Harness API',
	description:
		'Public TypeScript declarations for this version of svarness.',
};

function extension_declarations() {
	const here = import.meta.dirname;
	const built = existsSync(join(here, 'extension.d.ts'));
	const root = built ? here : join(here, '../../../domain/src');
	const suffix = built ? '.d.ts' : '.ts';

	const files = new Set([
		join(root, 'harness-api', 'index' + suffix),
	]);

	const declarations: string[] = [];

	for (const file of files) {
		const code = readFileSync(file, 'utf8').trimEnd();

		for (const [, dependency] of code.matchAll(
			/from ['"](\.{1,2}\/[\w./-]+)\.js['"]/g,
		))
			files.add(join(dirname(file), dependency + suffix));

		declarations.push(
			'## ' + basename(file, suffix) + '\n\n```ts\n' + code + '\n```',
		);
	}

	return declarations.join('\n\n');
}

export function bundled_docs_dir(
	here: string = import.meta.dirname,
): string | undefined {
	return [join(here, 'docs'), join(here, '../../../../docs')].find(
		(dir) => existsSync(join(dir, 'commands.md')),
	);
}

export const docs_tools = [
	define_tool(
		docs_tool_name,
		"Search this version's offline svarness guides by task, including optional extensions, or read a result by page and heading. Empty page lists guides.",
		{
			query: {
				type: 'string',
				description:
					'What the user wants to do, e.g. "dictate messages". Returns ranked sections and excerpts.',
			},
			page: {
				type: 'string',
				description:
					'Read a page ("widgets") or a section ("talk#shortcuts"). Omit when searching.',
			},
		},
	),
];

function doc_files(dir: string) {
	return readdirSync(dir, { withFileTypes: true })
		.filter((item) => item.isFile() && item.name.endsWith('.md'))
		.map((item) => item.name);
}

function* guides(dir: string) {
	for (const file of doc_files(dir).sort()) {
		const page = file.slice(0, -3);

		const { title, description, body } = parse_doc(
			readFileSync(join(dir, file), 'utf8'),
		);

		if (description)
			yield { page, title: title ?? page, description, body };
	}

	if (dir === bundled_docs_dir())
		yield {
			...extension_reference,
			get body() {
				return extension_declarations();
			},
		};
}

export function list_docs(dir: string) {
	return Array.from(guides(dir), ({ page, title, description }) => ({
		page,
		title,
		description,
	}));
}

export function read_doc(dir: string, page: string) {
	if (page === extension_reference.page && dir === bundled_docs_dir())
		return extension_declarations();

	const file = `${page}.md`;

	if (doc_files(dir).includes(file))
		return parse_doc(readFileSync(join(dir, file), 'utf8')).body;
}

type DocsRequest = { page: string } | { query: string };

type DocsResult = { text: string; error?: boolean };

// Resolve source links after search so repository URLs don't affect ranking.
function source_links(text: string) {
	return text.replaceAll(
		'](../',
		'](https://github.com/svarness/svarness/blob/main/',
	);
}

export function lookup_docs(input: DocsRequest) {
	return lookup_in(bundled_docs_dir(), input);
}

function lookup_in(
	dir: string | undefined,
	input: DocsRequest,
): DocsResult {
	if (!dir)
		return {
			text: 'The svarness docs are not installed.',
			error: true,
		};

	try {
		if ('query' in input) {
			const results = search_guides(guides(dir), input.query);

			return {
				text:
					source_links(results) ||
					'No matching docs. Try another term or list the pages.',
			};
		}

		const target = input.page.trim();

		if (!target)
			return {
				text: list_docs(dir)
					.map((p) => `${p.page}  ${p.title}: ${p.description}`)
					.join('\n'),
			};

		const [name, anchor] = target.split(/#(.*)/);
		const page = name.replace(/\.md$/, '');
		const body = read_doc(dir, page);

		if (body === undefined)
			return {
				error: true,
				text: `No docs page "${page.slice(0, 64)}". Pages: ${list_docs(
					dir,
				)
					.map((p) => p.page)
					.join(', ')}.`,
			};

		if (!anchor) return { text: source_links(body) };
		const sections = markdown_sections(body);
		const section = sections.find((s) => s.id === anchor);

		if (section) return { text: source_links(section.text) };

		return {
			error: true,
			text: `No such section in ${page}. Headings: ${
				sections
					.map((s) => s.id)
					.filter(Boolean)
					.join(', ') || 'none'
			}.`,
		};
	} catch {
		return { text: 'Could not read the svarness docs.', error: true };
	}
}

const args_schema = v.strictObject({
	page: v.nullish(v.string()),
	query: v.nullish(v.string()),
});

export function run_docs(
	call: ToolCall,
	dir: string | undefined,
	on_tool?: (name: string) => void,
) {
	const args = v.safeParse(args_schema, call.arguments);

	if (call.argumentsError !== undefined || !args.success)
		return invalid_args(call, 'expected a page or query string');
	const { page, query } = args.output;

	if (query?.trim() && page?.trim())
		return invalid_args(call, 'pass a page or a query, not both');

	if (dir) on_tool?.(call.name);

	const result = lookup_in(
		dir,
		query?.trim() ? { query } : { page: page ?? '' },
	);

	return tool_result(call, result.text, result.error);
}
