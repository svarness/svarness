import type {
	ChatMessage,
	ToolUsage,
	UsageSummary,
	UsageTotals,
} from '@svarness/domain';
import {
	agent_usage_text,
	compact,
	scope_label,
	side_usage_text,
	usage_totals_text,
	type NoticeLine,
	type NoticePart,
} from '@svarness/presentation';
import {
	context_meter,
	last_request,
	request_context,
} from '@svarness/rules';
import type { AppServices } from './services.ts';

const tool_parts = (tools: ToolUsage[]): NoticePart[] =>
	tools.map(({ name, calls, errors, avg_ms }, i) => ({
		text: `${i ? ', ' : ''}${name} x${calls}${errors ? ` (${errors} failed)` : ''} ${avg_ms}ms`,
		role: errors ? 'failure' : undefined,
	}));

const model_name = (
	provider?: string | null,
	model?: string | null,
) => [provider, model].filter(Boolean).join('/') || 'Unknown model';

const bytes_text = (bytes: number) =>
	bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} kB`;

export function usage_notice(
	services: Pick<
		AppServices,
		'usage' | 'session_name' | 'codemode_measures'
	>,
	messages: readonly ChatMessage[] = [],
): NoticeLine[] {
	const report = services.usage('session', 'by_model');
	const { totals, tools, side, agents, models = [] } = report;

	const last = last_request(messages);
	const meter = last && context_meter(messages, last);
	const name = services.session_name?.();

	const lines: NoticeLine[] = [
		[
			{ text: scope_label('session'), role: 'heading' },
			{ text: `: ${usage_totals_text(report)}` },
		],
	];

	const identity = [
		name,
		last?.model && model_name(last.provider, last.model),
	].filter(Boolean);

	if (identity.length) lines.push([{ text: identity.join(' • ') }]);

	if (meter)
		lines.push({
			directive: 'progress',
			args: {
				label: `Context ${compact(meter.used)}/${compact(meter.window)}`,
				value: meter.used,
				max: meter.window,
			},
		});

	const writes = models.reduce(
		(sum, m) => sum + m.cache_write_tokens,
		0,
	);

	lines.push(...token_charts(totals, writes));

	// A missing price is also stored as zero. Only chart reported amounts.
	const priced = models.filter((m) => m.cost_usd > 0);

	if (priced.length)
		lines.push({
			directive: 'chart',
			args: { title: 'Reported cost by model (USD)' },
			body: priced.map(
				(m) =>
					`${model_name(m.provider, m.model)}: ${m.cost_usd.toFixed(6)}`,
			),
		});

	if (tools.length)
		lines.push(
			{
				directive: 'chart',
				args: { title: 'Top tools (calls)' },
				body: tools.map((t) => `${t.name}: ${t.calls}`),
			},
			tool_parts(tools),
		);

	if (side)
		lines.push([{ text: `Side requests: ${side_usage_text(side)}` }]);

	const scripts = services.codemode_measures?.();

	if (scripts?.runs)
		lines.push([
			{
				text: `Codemode: ${scripts.runs} ${scripts.runs === 1 ? 'run' : 'runs'}, ${scripts.calls} calls${scripts.failures ? ` (${scripts.failures} failed)` : ''}, ${Math.round(scripts.elapsedMs)} ms, ${bytes_text(scripts.inputBytes)} in / ${bytes_text(scripts.outputBytes)} out`,
				role: scripts.failures ? 'failure' : undefined,
			},
		]);

	if (agents?.length)
		lines.push({
			directive: 'details',
			args: { summary: `Agents (${agents.length})` },
			body: agents
				.map((a) => `Agent ${agent_usage_text(a)}`)
				.join('\n'),
		});
	lines.push(workspace_details(services.usage('workspace')));

	return lines;
}

function token_charts(totals: UsageTotals, writes: number) {
	const {
		input_tokens: input,
		output_tokens: output,
		cache_read_tokens: reads,
	} = totals;

	const prompt = request_context({
		...totals,
		cache_write_tokens: writes,
	});

	const lines: NoticeLine[] = [];

	if (prompt)
		lines.push({
			directive: 'progress',
			args: { label: 'Cache hits', value: reads, max: prompt },
		});

	if (prompt || output)
		lines.push({
			directive: 'chart',
			args: { title: 'Tokens' },
			body: [
				`Input: ${input}`,
				`Cache read: ${reads}`,
				...(writes ? [`Cache write: ${writes}`] : []),
				`Output: ${output}`,
			],
		});

	return lines;
}

function workspace_details({
	totals,
	side,
	tools,
}: UsageSummary): NoticeLine {
	const rows = [usage_totals_text({ totals })];

	if (side) rows.push(`Side requests: ${side_usage_text(side)}`);

	if (tools.length)
		rows.push(
			`Top tools: ${tool_parts(tools)
				.map((p) => p.text)
				.join('')}`,
		);

	return {
		directive: 'details',
		args: { summary: scope_label('workspace') },
		body: rows.join('\n'),
	};
}
