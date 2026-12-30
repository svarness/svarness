import {
	type EvalReport,
	type ObservabilityDay,
	type ObservabilityOverview,
	type ObservabilityRangeName,
	type ObservabilitySessions,
	type ObservabilityTools,
} from '@svarness/domain';
import {
	observability_params,
	type ObservabilityLocation,
} from '@svarness/presentation';
import { observability_range } from '@svarness/rules';

export type ObservabilityData =
	| { view: 'overview'; data: ObservabilityOverview }
	| { view: 'sessions'; data: ObservabilitySessions }
	| { view: 'tools'; data: ObservabilityTools }
	| { view: 'evals'; data: EvalReport[] };

export async function load_report(
	where: ObservabilityLocation,
	signal: AbortSignal,
): Promise<ObservabilityData> {
	const params = observability_params(where);

	const response = await fetch(
		`/api/observability/${where.view}?${params}`,
		{ signal },
	);

	if (!response.ok) throw new Error('Could not read the log.');

	return { view: where.view, data: await response.json() };
}

export const project_label = (workspace: string) =>
	workspace.split(/[\\/]/).filter(Boolean).at(-1) || workspace;

export function report_days(
	rows: ObservabilityDay[],
	range: ObservabilityRangeName,
	now: number,
) {
	if (!rows.length) return rows;
	const { from, offset_ms: offset } = observability_range(range, now);
	const start = from + offset;
	const first = Date.parse(rows[0].day);
	const last = Math.max(now + offset, Date.parse(rows.at(-1)!.day));

	const cursor = new Date(
		range === 'all' ? first : Math.min(first, start),
	);

	cursor.setUTCHours(0, 0, 0, 0);
	const by_day = new Map(rows.map((row) => [row.day, row]));
	const filled: ObservabilityDay[] = [];

	while (cursor.getTime() <= last) {
		const day = cursor.toISOString().slice(0, 10);
		filled.push(by_day.get(day) ?? { day, turns: 0, cost_usd: 0 });
		cursor.setUTCDate(cursor.getUTCDate() + 1);
	}

	return filled;
}
