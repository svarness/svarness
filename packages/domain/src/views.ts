import { max_view_name_chars } from './limits.ts';

export const max_view_items = 200;
export const max_view_nodes = 2000;
export const max_view_depth = 32;

export type ViewSpan = {
	type: 'span';
	text?: string;
	content?: string;
	fg?: string;
	bg?: string;
	bold?: boolean;
	italic?: boolean;
};

export type ViewLink = {
	type: 'link';
	href?: string;
	text?: string;
	content?: string;
	fg?: string;
};

export type ViewInline = string | ViewSpan | ViewLink;

export type ViewBox = {
	type: 'box';
	flexDirection?: 'row' | 'column';
	gap?: number;
	padding?: number;
	paddingX?: number;
	paddingY?: number;
	paddingLeft?: number;
	margin?: number;
	marginTop?: number;
	border?: boolean | readonly ('top' | 'right' | 'bottom' | 'left')[];
	borderColor?: string;
	backgroundColor?: string;
	width?: number | `${number}%`;
	height?: number | `${number}%`;
	flexGrow?: number;
	flexShrink?: number;
	children?: ViewBlock[];
};

export type ViewText = {
	type: 'text';
	text?: string;
	content?: string;
	fg?: string;
	bg?: string;
	bold?: boolean;
	italic?: boolean;
	pre?: boolean;
	children?: ViewInline[];
};

export type ViewCallout = {
	type: 'callout';
	kind?: 'info' | 'tip' | 'warning' | 'danger';
	title?: string;
	text?: string;
};

export type ViewChart = {
	type: 'chart';
	title?: string;
	chart_type?: 'bar' | 'sparkline';
	rows?: unknown[];
};

export type ViewTree = {
	type: 'tree';
	title?: string;
	paths?: unknown[];
};

export type ViewProgress = {
	type: 'progress';
	value?: unknown;
	max?: unknown;
	label?: string;
};

export type ViewBlock =
	| ViewBox
	| ViewText
	| ViewCallout
	| ViewChart
	| ViewTree
	| ViewProgress;

export type PreparedView =
	| { ok: true; node: ViewBlock; cut: boolean }
	| { ok: false; errors: string[] };

export function view_name_problem(label: string) {
	if (!label) return 'name is empty.';
	const length = Array.from(label).length;

	if (length > max_view_name_chars)
		return `name is ${length} characters; the limit is ${max_view_name_chars}.`;

	if (!/^[\p{L}\p{N} ._-]+$/u.test(label))
		return 'use letters, digits, spaces, dots, dashes or underscores.';
}

export function safe_href(value: unknown): string | undefined {
	if (typeof value !== 'string') return;
	const href = value.trim();

	if (!href || !URL.canParse(href)) return;
	const { protocol } = new URL(href);

	return protocol === 'http:' || protocol === 'https:'
		? href
		: undefined;
}

const is_record = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

const opt_str = (v: unknown) =>
	typeof v === 'string'
		? v
		: typeof v === 'number' || typeof v === 'boolean'
			? String(v)
			: undefined;

const opt_bool = (v: unknown) =>
	typeof v === 'boolean' ? v : undefined;

const opt_num = (v: unknown) =>
	typeof v === 'number' && Number.isFinite(v) ? v : undefined;

const opt_dim = (v: unknown): number | `${number}%` | undefined => {
	if (typeof v === 'number' && Number.isFinite(v)) return v;

	if (typeof v === 'string' && /^\d+(?:\.\d+)?%$/.test(v))
		return v as `${number}%`;
};

const valid_edges = new Set(['top', 'right', 'bottom', 'left']);

const opt_border = (v: unknown): ViewBox['border'] => {
	if (typeof v === 'boolean') return v;

	if (!Array.isArray(v)) return undefined;
	const edges = v.filter(
		(e): e is 'top' | 'right' | 'bottom' | 'left' =>
			typeof e === 'string' && valid_edges.has(e),
	);

	return edges.length ? edges : undefined;
};

type WalkState = {
	nodes: number;
	cut: boolean;
	errors: string[];
};

function parse_inline(
	value: unknown,
	state: WalkState,
	path: string,
): ViewInline | undefined {
	if (
		typeof value === 'string' ||
		typeof value === 'number' ||
		typeof value === 'boolean'
	)
		return String(value);

	if (!is_record(value)) {
		state.errors.push(
			`${path}: inline child must be a string, span or link.`,
		);

		return;
	}

	const type = value.type;

	if (type === 'span') {
		return {
			type: 'span',
			text: opt_str(value.text ?? value.content),
			fg: typeof value.fg === 'string' ? value.fg : undefined,
			bg: typeof value.bg === 'string' ? value.bg : undefined,
			bold: opt_bool(value.bold),
			italic: opt_bool(value.italic),
		};
	}

	if (type === 'link') {
		return {
			type: 'link',
			href: typeof value.href === 'string' ? value.href : undefined,
			text: opt_str(value.text ?? value.content),
			fg: typeof value.fg === 'string' ? value.fg : undefined,
		};
	}

	const label =
		typeof type === 'string'
			? type
			: type === undefined
				? ''
				: typeof type;

	state.errors.push(
		`${path}: unsupported inline node type "${label}".`,
	);
}

function parse_box(
	raw: Record<string, unknown>,
	state: WalkState,
	depth: number,
	path: string,
): ViewBox {
	const raw_children = Array.isArray(raw.children)
		? raw.children
		: [];

	const limit = Math.min(raw_children.length, max_view_items);

	if (raw_children.length > limit) state.cut = true;
	const children: ViewBlock[] = [];

	for (let i = 0; i < limit; i++) {
		if (state.nodes >= max_view_nodes) {
			state.cut = true;
			break;
		}

		const child = parse_block(
			raw_children[i],
			state,
			depth + 1,
			`${path}.children[${i}]`,
		);

		if (child) children.push(child);
	}

	const dir =
		raw.flexDirection === 'row' || raw.flexDirection === 'column'
			? raw.flexDirection
			: undefined;

	return {
		type: 'box',
		flexDirection: dir,
		gap: opt_num(raw.gap),
		padding: opt_num(raw.padding),
		paddingX: opt_num(raw.paddingX),
		paddingY: opt_num(raw.paddingY),
		paddingLeft: opt_num(raw.paddingLeft),
		margin: opt_num(raw.margin),
		marginTop: opt_num(raw.marginTop),
		border: opt_border(raw.border),
		borderColor:
			typeof raw.borderColor === 'string'
				? raw.borderColor
				: undefined,
		backgroundColor:
			typeof raw.backgroundColor === 'string'
				? raw.backgroundColor
				: undefined,
		width: opt_dim(raw.width),
		height: opt_dim(raw.height),
		flexGrow: opt_num(raw.flexGrow),
		flexShrink: opt_num(raw.flexShrink),
		children,
	};
}

function parse_block(
	raw: unknown,
	state: WalkState,
	depth: number,
	path: string,
): ViewBlock | undefined {
	if (depth > max_view_depth) {
		state.errors.push(
			`${path}: view nesting exceeds ${max_view_depth} levels.`,
		);

		return;
	}

	if (!is_record(raw)) {
		state.errors.push(`${path}: view node must be an object.`);

		return;
	}

	state.nodes++;

	switch (raw.type) {
		case 'box':
			return parse_box(raw, state, depth, path);
		case 'text': {
			let children: ViewInline[] | undefined;

			if (Array.isArray(raw.children)) {
				const limit = Math.min(raw.children.length, max_view_items);

				if (raw.children.length > limit) state.cut = true;
				children = [];

				for (let i = 0; i < limit; i++) {
					const item = parse_inline(
						raw.children[i],
						state,
						`${path}.children[${i}]`,
					);

					if (item !== undefined) children.push(item);
				}
			}

			return {
				type: 'text',
				text: opt_str(raw.text ?? raw.content),
				fg: typeof raw.fg === 'string' ? raw.fg : undefined,
				bg: typeof raw.bg === 'string' ? raw.bg : undefined,
				bold: opt_bool(raw.bold),
				italic: opt_bool(raw.italic),
				pre: opt_bool(raw.pre),
				...(children && { children }),
			};
		}
		case 'callout': {
			const kind =
				raw.kind === 'info' ||
				raw.kind === 'tip' ||
				raw.kind === 'warning' ||
				raw.kind === 'danger'
					? raw.kind
					: undefined;

			return {
				type: 'callout',
				kind,
				title: opt_str(raw.title),
				text: opt_str(raw.text),
			};
		}
		case 'chart': {
			const rows = Array.isArray(raw.rows) ? raw.rows : [];

			if (rows.length > max_view_items) state.cut = true;

			const chart_type =
				raw.chart_type === 'sparkline' || raw.variant === 'sparkline'
					? 'sparkline'
					: 'bar';

			return {
				type: 'chart',
				title: opt_str(raw.title),
				chart_type,
				rows: rows.slice(0, max_view_items),
			};
		}
		case 'tree': {
			const paths = Array.isArray(raw.paths) ? raw.paths : [];

			if (paths.length > max_view_items) state.cut = true;

			return {
				type: 'tree',
				title: opt_str(raw.title),
				paths: paths.slice(0, max_view_items),
			};
		}
		case 'progress':
			return {
				type: 'progress',
				value: raw.value,
				max: raw.max,
				label: opt_str(raw.label),
			};
		default: {
			const label =
				typeof raw.type === 'string'
					? raw.type
					: raw.type === undefined
						? ''
						: typeof raw.type;

			state.errors.push(
				`${path}: unsupported node type "${label}". Use box, text, callout, chart, tree or progress.`,
			);
		}
	}
}

export function prepare_view(value: unknown): PreparedView {
	const root = Array.isArray(value)
		? { type: 'box', children: value }
		: value;

	const state: WalkState = { nodes: 0, cut: false, errors: [] };
	const node = parse_block(root, state, 0, 'view');

	if (state.errors.length || !node)
		return { ok: false, errors: state.errors };

	return { ok: true, node, cut: state.cut };
}

export const view_example = {
	name: 'Package sizes',
	script:
		"const text = await tools.workspace.read({ path: 'package.json' });\n" +
		"const lines = text.split('\\n');\n" +
		'const deps = Object.keys(JSON.parse(text).dependencies ?? {});\n' +
		'return {\n' +
		"\ttype: 'box', gap: 1, children: [\n" +
		"\t\t{ type: 'text', bold: true, text: `package.json: ${lines.length} lines` },\n" +
		'\t\t...(deps.length\n' +
		"\t\t\t? deps.map((dep, i) => ({ type: 'text', children: [{ type: 'span', fg: 'gray', text: `${i + 1}. ` }, dep] }))\n" +
		"\t\t\t: [{ type: 'text', text: 'No dependencies' }]),\n" +
		"\t\t{ type: 'progress', value: deps.length, max: 20, label: 'deps' },\n" +
		'\t],\n' +
		'};',
};

export const views_prompt =
	'To show structured results, call create_view with a short name and a read-only codemode async function body (tools.workspace.read, tools.workspace.list; no shell) that returns a JSON view tree. ' +
	'Node types: ' +
	'{ type: "box", flexDirection?, gap?, padding?, paddingX?, paddingY?, border?, borderColor?, backgroundColor?, width?, height?, children: ViewNode[] }; ' +
	'{ type: "text", text?, fg?, bg?, bold?, italic?, pre?, children?: (string | { type: "span", text, fg?, bg?, bold?, italic? } | { type: "link", href, text, fg? })[] }; ' +
	'{ type: "callout", kind?: "info"|"tip"|"warning"|"danger", title?, text }; ' +
	'{ type: "chart", title?, chart_type?: "bar"|"sparkline", rows: { label, value }[] }; ' +
	'{ type: "tree", title?, paths: string[] }; ' +
	'{ type: "progress", value, max?, label? }. ' +
	`Link href must be http(s). At most ${max_view_items} items in one list and ${max_view_nodes} nodes total (excess items are cut with a note). Example:\n` +
	view_example.script;
