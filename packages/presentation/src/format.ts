import { request_totals } from '@svarness/core';
import type {
	AgentUsage,
	Compaction,
	ContextMeter,
	SideUsage,
	Telemetry,
	UsageScope,
	UsageSummary,
	UsageTotals,
} from '@svarness/domain';

export const usage_unavailable = 'Usage is not available.';

export const disclosure_marker = (open: boolean) =>
	open ? '⌄ ' : '› ';

export const line_noun = (count: number) =>
	count === 1 ? 'line' : 'lines';

export function ago(from: number, at: number) {
	const seconds = Math.max(0, Math.floor((at - from) / 1000));

	if (seconds < 60) return `${seconds}s ago`;
	const minutes = Math.floor(seconds / 60);

	if (minutes < 60) return `${minutes}m ago`;

	return `${Math.floor(minutes / 60)}h ago`;
}

export const ago_short = (from: number, at: number) =>
	ago(from, at).replace(' ago', '');

export function size_text(bytes: number) {
	if (bytes < 1024) return `${bytes} B`;

	if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;

	if (bytes < 1024 ** 3)
		return `${(bytes / 1024 ** 2).toFixed(1)} MB`;

	return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

export function compact(n: number) {
	if (n < 1000) return String(n);

	const steps = [
		[1000, 'k'],
		[1_000_000, 'M'],
		[1_000_000_000, 'B'],
	] as const;

	let index = steps.findLastIndex(([size]) => n >= size);

	if (
		Math.round(n / steps[index]![0]) >= 1000 &&
		index < steps.length - 1
	)
		index++;

	const [size, suffix] = steps[index]!;
	const tenths = Math.round((n * 10) / size);

	return tenths < 100
		? `${(tenths / 10).toFixed(1)}${suffix}`
		: `${Math.round(n / size)}${suffix}`;
}

export const meter_text = (m: ContextMeter) =>
	`${compact(m.used)} / ${compact(m.window)} (${m.percent}%)`;

function compacted_turns({ turns, split }: Compaction) {
	const whole = `${turns} ${turns === 1 ? 'turn' : 'turns'}`;

	if (!split) return whole;

	return turns ? `${whole} and part of another` : 'part of a turn';
}

export const compaction_label = (c: Compaction) =>
	`Compacted ${compacted_turns(c)}: ${compact(c.tokens_before)} → ${compact(c.tokens_after)} tokens`;

export const money = (usd: number) =>
	`$${usd < 0.01 ? usd.toFixed(4) : usd.toFixed(2)}`;

export function format_elapsed(ms: number) {
	const total = Math.floor(ms / 1000);
	const minutes = Math.floor(total / 60);

	if (minutes < 1) return `${total}s`;

	const hours = Math.floor(minutes / 60);
	const rest = `${minutes % 60}m ${total % 60}s`;

	return hours ? `${hours}h ${rest}` : rest;
}

export function seconds(ms: number) {
	const tenths = Math.round(ms / 100);

	if (tenths >= 600) return format_elapsed(tenths * 100);

	return `${(tenths / 10).toFixed(1)}s`;
}

export const scope_label = (scope: UsageScope) =>
	scope === 'session' ? 'This session' : 'This workspace';

export type ShownTotals = Omit<
	UsageTotals,
	'cache_read_tokens' | 'tool_errors'
> &
	Partial<Pick<UsageTotals, 'tool_errors'>>;

const requests_text = (count: number) =>
	`${count} ${count === 1 ? 'request' : 'requests'}`;

export function stats_text(...groups: (string | undefined)[][]) {
	return groups
		.map((group) => group.filter(Boolean).join('  '))
		.filter(Boolean)
		.join('  │  ');
}

export function usage_totals_text({
	totals: t,
	active,
}: {
	totals: ShownTotals;
	active?: UsageSummary['active'];
}) {
	const saved = stats_text(
		[
			`${t.turns} ${t.turns === 1 ? 'turn' : 'turns'}`,
			active ? undefined : requests_text(t.requests),
			`${t.tools} tool ${t.tools === 1 ? 'call' : 'calls'}` +
				(t.tool_errors ? ` (${t.tool_errors} failed)` : ''),
		],
		[tokens_text(t.input_tokens, t.output_tokens)],
		[
			t.cost_usd ? money(t.cost_usd) : undefined,
			seconds(t.duration_ms),
		],
	);

	if (active === undefined) return saved;

	if (active === null)
		return `Saved: ${saved}  │  Active usage unknown`;

	return stats_text(
		[
			requests_text(t.requests + active.requests),
			`(${t.requests} saved + ${active.requests} active)`,
		],
		['Saved:', saved],
		[
			'Active:',
			tokens_text(active.input_tokens, active.output_tokens),
			active.cost_usd ? money(active.cost_usd) : undefined,
		],
	);
}

export const side_usage_text = (side: readonly SideUsage[]) =>
	side
		.map(
			(s) =>
				`${s.kind} x${s.requests}` +
				(s.cost_usd ? ` ${money(s.cost_usd)}` : ''),
		)
		.join(', ');

export const agent_usage_text = (agent: AgentUsage) =>
	stats_text(
		[agent.name + ':', requests_text(agent.requests)],
		[tokens_text(agent.input_tokens, agent.output_tokens)],
		[
			agent.cost_usd ? money(agent.cost_usd) : undefined,
			agent.detail,
		],
	);

export const tokens_text = (input: number, output: number) =>
	stats_text(['↑' + compact(input), '↓' + compact(output)]);

export function reply_ms({ requests, tools }: Telemetry) {
	const spans = [...requests, ...tools];

	return spans.length
		? Math.max(...spans.map((s) => s.ended_at)) -
				Math.min(...spans.map((s) => s.started_at))
		: 0;
}

export function short_model_id(id: string): string {
	return id.slice(id.lastIndexOf('/') + 1);
}

export function usage_line(telemetry: Telemetry) {
	const { requests } = telemetry;
	const model = requests.findLast((r) => r.model)?.model;
	const totals = request_totals(requests);

	return stats_text(
		[
			model ? short_model_id(model) : undefined,
			requests_text(totals.rounds),
		],
		[tokens_text(totals.input_tokens, totals.output_tokens)],
		[
			totals.cost_usd > 0 ? money(totals.cost_usd) : undefined,
			seconds(reply_ms(telemetry)),
		],
	);
}

export const worked_text = (telemetry: Telemetry) =>
	`Worked for ${seconds(reply_ms(telemetry))}`;

export const percent_text = (share: number) =>
	`${(share * 100).toFixed(share > 0 && share < 0.1 ? 1 : 0)}%`;

export const duration_text = (ms: number) =>
	ms < 1000 ? `${Math.round(ms)}ms` : seconds(ms);
