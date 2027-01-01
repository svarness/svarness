import {
	render_tool_signature,
	render_tool_sample as sample,
} from './declarations.ts';
import type { ToolInfo } from './types.ts';

export {
	render_tool_output_type,
	render_tool_signature,
	resolve_schema_ref,
	schema_to_type,
} from './declarations.ts';

// `api()` shows this many tools per query unless the script passes a count.
const default_limit = 10;

const max_summary_chars = 80;

type Spec =
	| { kind: 'search'; text: string }
	| { kind: 'group'; name: string }
	| { kind: 'prefix'; text: string };

type Query = Spec & { limit: number | undefined };

type Rank = { tool: ToolInfo; score: number; matched: number };

/** The words a tool's name, description or group is matched against. */
function words(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean);
}

/** Each registration has one script address. Ambiguous or incomplete paths
 * use the registration's own key under extensions, never a second spelling. */
export function script_catalog(tools: readonly ToolInfo[]) {
	const paths = tools.map(
		(tool) => tool.script_path?.split('.') ?? [],
	);

	const defaults = new Set(tools.map((tool) => tool.name));

	const count = new Map<string, number>();
	const prefixes = new Set<string>();

	for (const parts of paths) {
		if (parts.length < 2 || parts.some((part) => !part)) continue;
		const path = parts.join('.');
		count.set(path, (count.get(path) ?? 0) + 1);

		for (let i = 1; i < parts.length; i++)
			prefixes.add(parts.slice(0, i).join('.'));
	}

	return tools.map((tool, index) => {
		const path = tool.script_path;

		const usable =
			path !== undefined &&
			count.get(path) === 1 &&
			!prefixes.has(path) &&
			!paths[index].some(
				(_, i, parts) =>
					i > 0 && count.has(parts.slice(0, i).join('.')),
			);

		const [root, key] = paths[index];

		const shadows_default =
			root === 'extensions' && defaults.has(key);

		const parts =
			usable && !shadows_default
				? paths[index]
				: ['extensions', tool.name];

		return { tool, parts, name: parts.join('.') };
	});
}

export function render_tool_sample(tool: ToolInfo) {
	return sample(script_view([tool])[0]);
}

export function script_view(tools: readonly ToolInfo[]): ToolInfo[] {
	return script_catalog(tools).map(({ tool, name }) => {
		const view = { ...tool, name };
		delete view.script_path;

		return view;
	});
}

function namespace_of(tool: ToolInfo) {
	return tool.name.split('.')[0];
}

function summary(text: string | undefined): string {
	if (!text) return '';

	const flat = text.replace(/\s+/g, ' ').trim();

	return flat.length <= max_summary_chars
		? flat
		: `${flat.slice(0, max_summary_chars - 1).trimEnd()}…`;
}

function count(limit: number | undefined, available: number): number {
	if (limit === undefined || limit === Infinity) return available;

	if (!Number.isFinite(limit) || limit <= 0) return 0;

	return Math.min(Math.floor(limit), available);
}

function rank_tool(
	tool: ToolInfo,
	tokens: readonly string[],
	phrase: string,
): Rank {
	const name = tool.name.toLowerCase();
	const description = (tool.description ?? '').toLowerCase();
	const group = (tool.group ?? '').toLowerCase();
	const namespace = namespace_of(tool).toLowerCase();
	const parts = words(tool.name);
	const description_words = words(description);

	let score = 0;
	let matched = 0;

	if (phrase) {
		if (name === phrase) score += 1000;
		else if (parts.includes(phrase)) score += 260;
		else if (namespace === phrase) score += 220;
		else if (group === phrase) score += 200;
		else if (name.includes(phrase)) score += 90;

		if (description.includes(phrase)) score += 20;
	}

	for (const token of tokens) {
		let hit = 0;

		if (name === token) hit = 500;
		else if (parts.includes(token)) hit = 150;
		else if (namespace === token) hit = 130;
		else if (name.includes(token)) hit = 100;

		if (group === token) hit = Math.max(hit, 80);
		else if (group.includes(token)) hit = Math.max(hit, 40);

		if (description_words.includes(token)) hit = Math.max(hit, 30);
		else if (description.includes(token)) hit = Math.max(hit, 12);

		if (hit) matched++;
		score += hit;
	}

	return { tool, score, matched };
}

function by_rank(a: Rank, b: Rank): number {
	return (
		b.score - a.score ||
		a.tool.name.length - b.tool.name.length ||
		a.tool.name.localeCompare(b.tool.name)
	);
}

/** Every word must match; when none does, the tools that match any word. */
function ranked(
	tools: readonly ToolInfo[],
	query: string,
): ToolInfo[] {
	const text = query.trim();
	const tokens = words(text);

	if (!tokens.length) return [...tools];

	const ranks = tools.map((tool) =>
		rank_tool(tool, tokens, text.toLowerCase()),
	);

	const every = ranks
		.filter((rank) => rank.matched === tokens.length)
		.sort(by_rank);

	if (every.length) return every.map((rank) => rank.tool);

	return ranks
		.filter((rank) => rank.matched > 0)
		.sort(by_rank)
		.map((rank) => rank.tool);
}

/**
 * Tools ranked by relevance to `query` over name, description and
 * group. Every word must match; when none does, the tools that match any word
 * are returned instead. An empty query lists the tools in their given order.
 */
export function search_tools(
	tools: readonly ToolInfo[],
	query: string,
	limit?: number,
): ToolInfo[] {
	return search_view(script_view(tools), query, limit);
}

export function search_view(
	view: readonly ToolInfo[],
	query: string,
	limit?: number,
	preferred?: string,
): ToolInfo[] {
	const matches = ranked(view, query);
	const cap = count(limit, view.length);

	if (preferred !== undefined) {
		const selected = view.find((tool) => tool.name === preferred);

		if (selected)
			return [
				selected,
				...matches.filter((tool) => tool.name !== preferred),
			].slice(0, cap);
	}

	return matches.slice(0, cap);
}

function spec_of(text: string): Spec | undefined {
	const trimmed = text.trim();

	if (!trimmed) return undefined;

	if (trimmed.startsWith('@') && trimmed.length > 1)
		return { kind: 'group', name: trimmed.slice(1) };

	if (trimmed.endsWith('*') && trimmed.length > 1)
		return { kind: 'prefix', text: trimmed.slice(0, -1) };

	return { kind: 'search', text: trimmed };
}

function named(value: Record<string, unknown>): Spec | undefined {
	const name = value.group ?? value.namespace;

	if (typeof name === 'string' && name.trim())
		return { kind: 'group', name: name.trim() };

	if (typeof value.query === 'string') return spec_of(value.query);

	return undefined;
}

/**
 * Parse `api()`'s arguments: query strings, a count, and
 * `{ query, group, namespace, limit }` objects.
 */
function queries_of(args: readonly unknown[]) {
	const specs: Spec[] = [];
	let limit: number | undefined;

	for (const arg of args) {
		if (typeof arg === 'number') {
			limit = arg;

			continue;
		}

		if (typeof arg === 'string') {
			const spec = spec_of(arg);

			if (spec) specs.push(spec);

			continue;
		}

		if (!arg || typeof arg !== 'object' || Array.isArray(arg))
			continue;

		const value = arg as Record<string, unknown>;

		if (typeof value.limit === 'number') limit = value.limit;

		const spec = named(value);

		if (spec) specs.push(spec);
	}

	return {
		queries: specs.map((spec) => ({ ...spec, limit })),
		limit,
	};
}

function in_group(tool: ToolInfo, name: string): boolean {
	const wanted = name.toLowerCase();

	return (
		(tool.group ?? '').toLowerCase() === wanted ||
		namespace_of(tool).toLowerCase() === wanted
	);
}

function starts_with(tool: ToolInfo, prefix: string): boolean {
	const wanted = prefix.toLowerCase();

	return (
		tool.name.toLowerCase().startsWith(wanted) ||
		(tool.group ?? '').toLowerCase().startsWith(wanted)
	);
}

function find(tools: readonly ToolInfo[], query: Query): ToolInfo[] {
	switch (query.kind) {
		case 'group':
			return tools.filter((tool) => in_group(tool, query.name));
		case 'prefix':
			return tools
				.filter((tool) => starts_with(tool, query.text))
				.sort((a, b) => a.name.localeCompare(b.name));
		default:
			return ranked(tools, query.text);
	}
}

function line(tool: ToolInfo): string {
	const group = tool.group ? `[${tool.group}] ` : '';
	const summary_text = summary(tool.description);

	return (
		group +
		render_tool_signature(tool, { inline: true }) +
		(summary_text ? ' — ' + summary_text : '')
	);
}

function label(query: Query): string {
	switch (query.kind) {
		case 'group':
			return `group ${query.name}`;
		case 'prefix':
			return `${query.text}*`;
		default:
			return `'${query.text}'`;
	}
}

/** The argument that asks `api()` for this query again. */
function argument(query: Query): string {
	switch (query.kind) {
		case 'group':
			return `{group: '${query.name}'}`;
		case 'prefix':
			return `'${query.text}*'`;
		default:
			return `'${query.text}'`;
	}
}

function more(query: Query, limit: number): string {
	return `api(${argument(query)}, ${limit}) shows more.`;
}

function section(
	tools: readonly ToolInfo[],
	query: Query,
	shown: Set<string>,
): string[] {
	const found = find(tools, query);

	if (!found.length)
		return [
			`${label(query)}: no tool matches. ALL_TOOLS lists every name; api() lists all signatures.`,
		];

	const fresh = found.filter((tool) => !shown.has(tool.name));

	for (const tool of fresh) shown.add(tool.name);

	if (!fresh.length)
		return [`${label(query)}: every match was listed above.`];

	const cap = count(query.limit ?? default_limit, fresh.length);

	const total =
		fresh.length === found.length
			? `${found.length}`
			: `${fresh.length} of ${found.length}`;

	const lines = [
		`${label(query)}: ${total} ${found.length === 1 ? 'tool' : 'tools'}`,
	];

	for (const tool of fresh.slice(0, cap)) lines.push(line(tool));

	if (fresh.length > cap)
		lines.push(
			`… ${fresh.length - cap} more. ${more(query, fresh.length)}`,
		);

	return lines;
}

/**
 * The catalog a script searches from: `api()` lists every tool and its
 * signature; each further argument adds a ranked section (a query string, a
 * `name*` prefix, `@group`, or `{ query, group, namespace, limit }`). Tools
 * already listed in an earlier section are not repeated. A number sets the
 * count shown per section.
 */
export function api(
	tools: readonly ToolInfo[],
	...args: unknown[]
): string {
	if (!tools.length) return 'No tools are available in this script.';

	const view = script_view(tools);
	const { queries, limit } = queries_of(args);

	if (!queries.length) {
		const cap = count(limit ?? default_limit, view.length);

		const lines = [
			`${view.length} ${view.length === 1 ? 'tool' : 'tools'}`,
		];

		for (const tool of view.slice(0, cap)) lines.push(line(tool));

		if (view.length > cap)
			lines.push(
				`… ${view.length - cap} more. api(${Math.max(default_limit * 2, 20)}) lists more.`,
			);

		return lines.join('\n');
	}

	const shown = new Set<string>();

	return queries
		.map((query) => section(view, query, shown).join('\n'))
		.join('\n\n');
}
