import type { Conversation } from '@svarness/core';
import {
	default_observability_range,
	type ObservabilityOverview,
	type ObservabilityRangeName,
	type ObservabilityTools,
} from '@svarness/domain';
import type {
	NoticeContent,
	NoticePart,
} from '@svarness/presentation';
import {
	ago,
	ansi_spans,
	clip_segments,
	compact,
	duration_text,
	failures_title,
	money,
	no_failures_text,
	observability_empty,
	observability_hash,
	observability_range_labels,
	observability_title,
	observability_unavailable,
	percent_text,
	stats_text,
	tokens_text,
	trace_hash,
	wrap_pieces,
} from '@svarness/presentation';
import {
	is_observability_range,
	is_overview_empty,
	observability_range,
} from '@svarness/rules';
import type { AppServices } from '../services.ts';
import { string_width } from '../string-width.ts';
import {
	argument_choices,
	observability_options,
} from './commands.ts';

export type ObservabilityServices = Pick<
	AppServices,
	'observability' | 'dashboard_url'
>;

const range_usage = `Usage: /observability [${observability_options.join('|')}]`;
const tools_shown = 5;
const failures_shown = 5;
const traces_shown = 3;
const name_width = 22;
const fallback_width = 96;

const notice_margin = 6;
const error_lines = 3;
const error_indent = '  ';

function wrap_error(
	head: string,
	error: string,
	width: number,
): NoticePart[][] {
	const lines = wrap_pieces(
		ansi_spans(head + error).map(({ text, style = {} }) => ({
			text,
			style,
		})),
		width - error_indent.length,
		string_width,
	);

	return lines.slice(0, error_lines).map(({ pieces }, i) => {
		if (i) pieces.unshift({ text: error_indent, style: {} });

		if (i === error_lines - 1 && lines.length > error_lines)
			pieces.push({ text: '…', style: {} });

		return clip_segments(pieces, width, string_width).map((part) => ({
			...part,
			role: 'failure',
		}));
	});
}

export const notice_width = (columns?: number) =>
	columns
		? Math.max(error_indent.length + 2, columns - notice_margin)
		: fallback_width;

export function parse_range(args: string): ObservabilityRangeName {
	const name = args.trim() || default_observability_range;

	if (!is_observability_range(name)) throw new Error(range_usage);

	return name;
}

export const range_completion = argument_choices(
	observability_options.map((name) => ({
		id: name,
		label: name,
		description:
			name === 'tui' || name === 'trace'
				? 'Follow this session in the terminal'
				: observability_range_labels[name],
	})),
);

const report_row = (
	text: string,
	role?: NoticePart['role'],
): NoticePart[] => [{ text, role }];

export function table_name(name: string, short?: string | null) {
	const label = short ?? name;

	if (label.length <= name_width) return label;
	const tail = Math.floor((name_width - 1) / 2);
	const head = name_width - 1 - tail;

	return `${label.slice(0, head)}…${label.slice(label.length - tail)}`;
}

function tools_table(
	tools: ObservabilityTools['tools'],
	tools_url?: string,
) {
	if (!tools.length) return [report_row('No tool calls.')];

	const top = tools
		.toSorted(
			(a, b) =>
				Number(b.errors > 0) - Number(a.errors > 0) ||
				b.calls - a.calls ||
				b.errors - a.errors ||
				a.name.localeCompare(b.name),
		)
		.slice(0, tools_shown);

	const head = ['Tool', 'Calls', 'Err', 'p50', 'p95', 'max'];

	const rows = top.map((t) => [
		table_name(t.name, t.label),
		String(t.calls),
		String(t.errors),
		duration_text(t.p50_ms),
		duration_text(t.p95_ms),
		duration_text(t.max_ms),
	]);

	const widths = head.map((h, i) =>
		Math.max(h.length, ...rows.map((r) => r[i].length)),
	);

	const cells = (row: string[]) =>
		row
			.map((c, i) =>
				i ? c.padStart(widths[i]) : c.padEnd(widths[0]),
			)
			.join('  ');

	const table = [
		report_row(cells(head)),
		...rows.map((row, i) =>
			report_row(cells(row), top[i].errors ? 'failure' : undefined),
		),
	];

	const more = tools.length - top.length;

	if (more)
		table.push([
			{
				text: `+${more} more → Tools in dashboard`,
				href: tools_url,
			},
		]);

	return table;
}

function dashboard_links(
	base: string | undefined,
	range: ObservabilityRangeName,
	tools_url: string | undefined,
	failures: ObservabilityTools['failures'],
): NoticePart[] {
	if (!base)
		return report_row(
			'Live trace: /observability tui   Browser: /observability',
		);

	const ids = [...new Set(failures.map((f) => f.session_id))].slice(
		0,
		traces_shown,
	);

	return [
		{ text: 'Dashboard: ', role: 'heading' },
		{ text: 'Live trace', href: base + trace_hash({}) },
		{ text: '   ' },
		{
			text: 'Overview',
			href: base + observability_hash({ view: 'overview', range }),
		},
		{ text: '   ' },
		{ text: 'Tools', href: tools_url },
		...ids.flatMap((id) => [
			{ text: '   ' },
			{
				text: `Trace ${id.slice(0, 8)}`,
				href: base + trace_hash({ session: id }),
			},
		]),
	];
}

function overview_lines({
	totals: t,
	latency,
}: Pick<ObservabilityOverview, 'totals' | 'latency'>) {
	const calls = t.nested_tool_calls
		? 'Direct tool calls'
		: 'Tool calls';

	const failed = `Failed ${t.tool_errors} (${percent_text(t.error_rate)})`;

	const lines = [
		[
			...report_row(
				`Turns ${t.turns}  Requests ${t.requests}  ${calls} ${t.tool_calls}  `,
			),
			...report_row(failed, t.tool_errors ? 'failure' : undefined),
		],
		report_row(
			stats_text([
				tokens_text(t.input_tokens, t.output_tokens),
				t.cache_read_tokens
					? `${compact(t.cache_read_tokens)} cache read`
					: undefined,
			]),
		),
	];

	if (t.cost_usd)
		lines[0].push({ text: `  │  ${money(t.cost_usd)}` });

	if (latency)
		lines.push(
			report_row(
				'Model latency: ' +
					stats_text([
						`p50 ${duration_text(latency.p50_ms)}`,
						`p95 ${duration_text(latency.p95_ms)}`,
					]),
			),
		);

	return lines;
}

export async function observability_command(
	services: AppServices | undefined,
	args: string,
	phase: Conversation['phase'],
) {
	if (!services) throw new Error('Observability unavailable.');

	if (args === 'trace' || args === 'tui')
		return { kind: 'trace' } as const;

	if (!args) {
		if (!services.dashboard)
			throw new Error('The observability dashboard is unavailable.');
		const base = await services.dashboard();
		const url = phase === 'idle' ? base : base + trace_hash({});
		const opened = await services.open_url(url).catch(() => false);

		const label = opened
			? 'Opened observability'
			: 'Open observability in your browser';

		return {
			kind: 'message',
			text: `${label}: ${url}\nThis private link closes when you exit. Terminal trace: /observability tui`,
		} as const;
	}

	return {
		kind: 'message',
		text: observability_notice(services, args),
	} as const;
}

export function observability_notice(
	services: ObservabilityServices,
	args: string,
	now = Date.now(),
	columns: number | undefined = process.stdout.columns,
): NoticeContent {
	const range_name = parse_range(args);
	const reports = services.observability;

	if (!reports) return observability_unavailable;

	const range = observability_range(range_name, now);

	const overview = reports.summary(range);
	const base = services.dashboard_url?.();

	const tools_url =
		base &&
		base + observability_hash({ view: 'tools', range: range_name });

	const header = report_row(
		`${observability_title} › ${observability_range_labels[range_name]}`,
		'heading',
	);

	if (is_overview_empty(overview.totals))
		return [
			header,
			report_row(observability_empty),
			dashboard_links(base, range_name, tools_url, []),
		];
	const { tools, nested_tools, failures } = reports.tools(range);
	const { nested_tool_calls, nested_tool_errors } = overview.totals;

	return [
		header,
		...overview_lines(overview),
		dashboard_links(base, range_name, tools_url, failures),
		report_row(
			nested_tool_calls
				? 'Direct tools, failing first'
				: 'Tools, failing first',
			'heading',
		),
		...tools_table(tools, tools_url),
		...(nested_tool_calls
			? [
					report_row(
						`Nested codemode calls ${nested_tool_calls}  Failed ${nested_tool_errors}`,
						'heading',
					),
					...tools_table(nested_tools, tools_url),
				]
			: []),
		report_row(failures_title, 'heading'),
		...(failures.length
			? failures.slice(0, failures_shown).flatMap((f) => {
					const error = f.error_text.trim() || 'no error text';

					const scope = f.tool_scope === 'nested' ? 'nested ' : '';
					const head = `${ago(f.ts, now)} ${scope}${table_name(f.tool_name, f.label)}: `;

					return wrap_error(head, error, notice_width(columns));
				})
			: [report_row(no_failures_text)]),
	];
}
