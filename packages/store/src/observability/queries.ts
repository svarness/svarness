import type {
	ObservabilityDay,
	ObservabilityFailure,
	ObservabilityOverview,
	ObservabilityRange,
	ObservabilityScripts,
	ObservabilitySession,
	ObservabilityTool,
	ObservabilityTotals,
	SessionsFilter,
	ToolScope,
} from '@svarness/domain';
import { day_ms } from '@svarness/domain';
import type { Database } from '../db.ts';
import { session_key, type Where } from './rows.ts';

const slowest_count = 5;
const recent_session_count = 5;
const failure_count = 50;

export function percentile(values: readonly number[], p: number) {
	if (!values.length) return 0;
	const rank = Math.ceil(p * values.length);

	return values[Math.min(values.length, Math.max(1, rank)) - 1];
}

const day_name = (day: number) =>
	new Date(day * day_ms).toISOString().slice(0, 10);

const in_range = (column: string) =>
	`${column} >= $from AND ${column} < $to`;

const bounds = ({ from, to }: ObservabilityRange) => ({
	$from: from,
	$to: to,
});

type Params = Record<string, string | number>;

// columns.ts writes label first so unlabelled calls skip JSON parsing.
const tool_label = `CASE WHEN payload_json GLOB '{"label":*' THEN json_extract(payload_json, '$.label') END AS label`;

type ToolRow = {
	tool_scope: ToolScope;
	name: string;
	label: string | null;
	duration_ms: number;
	is_error: number;
};

function tool_stats(rows: readonly ToolRow[]): ObservabilityTool[] {
	const by_name = Map.groupBy(rows, (row) => row.name);
	const owners = new Map<string, string | null>();

	for (const { label, name } of rows) {
		if (!label || by_name.has(label)) continue;

		if (!owners.has(label)) owners.set(label, name);
		else if (owners.get(label) !== name) owners.set(label, null);
	}

	return [...by_name].map(([name, list]) => {
		const durations = list
			.map((r) => r.duration_ms)
			.sort((a, b) => a - b);

		const { label } = list[0];

		const unique =
			label &&
			owners.get(label) === name &&
			list.every((r) => r.label === label);

		return {
			name,
			...(unique && { label }),
			calls: list.length,
			errors: list.filter((r) => r.is_error).length,
			p50_ms: percentile(durations, 0.5),
			p95_ms: percentile(durations, 0.95),
			max_ms: durations[durations.length - 1],
			total_ms: durations.reduce((sum, d) => sum + d, 0),
		};
	});
}

const event_totals = `
	count(*) FILTER (WHERE tool_scope = 'direct') AS tool_calls,
	count(*) FILTER (WHERE tool_scope = 'direct' AND is_error = 1) AS tool_errors,
	count(*) FILTER (WHERE tool_scope = 'nested') AS nested_tool_calls,
	count(*) FILTER (WHERE tool_scope = 'nested' AND is_error = 1) AS nested_tool_errors,
	coalesce(sum(input_tokens), 0) AS input_tokens,
	coalesce(sum(output_tokens), 0) AS output_tokens,
	coalesce(sum(cost_usd), 0) AS cost_usd`;

const session_columns = `
	session_id, workspace,
	(SELECT request.model FROM events request
	 WHERE request.session_id = events.session_id AND request.workspace = events.workspace
	 AND request.type = 'request' AND request.model IS NOT NULL AND ${in_range('request.ts')}
	 ORDER BY request.id DESC LIMIT 1) AS model,
	${event_totals},
	min(ts) AS first_at,
	max(ts) AS last_at`;

function tools(db: Database, range: ObservabilityRange) {
	const rows = db
		.prepare<ToolRow, Params>(
			`SELECT tool_scope, tool_name AS name, ${tool_label}, duration_ms, coalesce(is_error, 0) AS is_error
			FROM tool_spans WHERE ${in_range('ended_at')}`,
		)
		.all(bounds(range));

	const { direct = [], nested = [] } = Object.groupBy(
		rows,
		(row) => row.tool_scope,
	);

	const ranked = (calls: ToolRow[]) =>
		tool_stats(calls).sort(
			(a, b) =>
				b.total_ms - a.total_ms || a.name.localeCompare(b.name),
		);

	return { tools: ranked(direct), nested_tools: ranked(nested) };
}

// Only the parent knows whether its failed calls prevented the script
// from succeeding. Nested spans are counted separately in tools().
function script_metrics(db: Database, range: ObservabilityRange) {
	return db
		.prepare<ObservabilityScripts, Params>(
			`WITH scripts AS MATERIALIZED (
				SELECT is_error,
					json_extract(payload_json, '$.metrics.failures') AS failures,
					json_extract(payload_json, '$.metrics.queueMs') AS queue_ms,
					json_extract(payload_json, '$.metrics.startupMs') AS startup_ms,
					json_extract(payload_json, '$.metrics.reused') AS reused,
					json_extract(payload_json, '$.metrics.inputBytes') AS input_bytes,
					json_extract(payload_json, '$.metrics.outputBytes') AS output_bytes
				FROM tool_spans
				WHERE tool_scope = 'direct' AND tool_name = 'codemode'
				AND ${in_range('ended_at')} AND json_valid(payload_json)
			)
			SELECT count(*) AS runs,
				count(*) FILTER (WHERE is_error = 0 AND failures > 0) AS succeeded_with_failures,
				sum(queue_ms) AS queue_ms, sum(startup_ms) AS startup_ms, sum(reused) AS reused,
				sum(input_bytes) AS input_bytes, sum(output_bytes) AS output_bytes
			FROM scripts
			WHERE failures IS NOT NULL AND reused IS NOT NULL
			AND queue_ms IS NOT NULL AND startup_ms IS NOT NULL
			AND input_bytes IS NOT NULL AND output_bytes IS NOT NULL
			HAVING count(*) > 0`,
		)
		.get(bounds(range));
}

function failures(db: Database, range: ObservabilityRange) {
	return db
		.prepare<ObservabilityFailure, Params>(
			`SELECT ended_at AS ts, workspace, session_id, turn_id, call_id,
				tool_name, ${tool_label}, coalesce(error_text, '') AS error_text, exit_code,
				span_id, tool_scope
			FROM tool_spans
			WHERE is_error = 1 AND ${in_range('ended_at')}
			ORDER BY ended_at DESC, id DESC LIMIT ${failure_count}`,
		)
		.all(bounds(range));
}

function report_scope(range: ObservabilityRange, workspace?: string) {
	const params: Params = bounds(range);

	if (workspace) params.$workspace = workspace;

	return {
		params,
		workspace_sql: workspace ? ' AND workspace = $workspace' : '',
	};
}

function turn_counts(
	db: Database,
	range: ObservabilityRange,
	workspace?: string,
) {
	const { params, workspace_sql } = report_scope(range, workspace);

	// Match turn_spans.ended_at without computing the rest of the view.
	// Filter by time only after finding the last event of each turn.
	const rows = db
		.prepare<Where & { day: number; turns: number }, Params>(
			`WITH turn_ends AS (
				SELECT workspace, session_id, max(ts) AS ended_at
				FROM events WHERE type NOT IN ('check', 'revert', 'side_request')${workspace_sql}
				GROUP BY workspace, session_id, turn_id
			)
			SELECT workspace, session_id,
				CAST((ended_at + $offset) / ${day_ms} AS INTEGER) AS day, count(*) AS turns
			FROM turn_ends WHERE ${in_range('ended_at')} GROUP BY workspace, session_id, day`,
		)
		.all({ ...params, $offset: range.offset_ms ?? 0 });

	const by_day = new Map<number, number>();
	const by_session = new Map<string, number>();
	let total = 0;

	for (const row of rows) {
		const key = session_key(row);
		by_session.set(key, (by_session.get(key) ?? 0) + row.turns);
		by_day.set(row.day, (by_day.get(row.day) ?? 0) + row.turns);
		total += row.turns;
	}

	return { by_day, by_session, total };
}

function report_summary(
	db: Database,
	range: ObservabilityRange,
	turns = turn_counts(db, range).total,
) {
	const row = db
		.prepare<
			Omit<ObservabilityTotals, 'turns' | 'error_rate'>,
			Params
		>(
			`SELECT
				${event_totals},
				count(DISTINCT json_array(workspace, session_id)) AS sessions,
				coalesce(sum(type = 'request'), 0) AS requests,
				coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
				coalesce(sum(cache_write_tokens), 0) AS cache_write_tokens
			FROM events WHERE type <> 'side_request' AND ${in_range('ts')}`,
		)
		.get(bounds(range))!;

	const error_rate = row.tool_calls
		? row.tool_errors / row.tool_calls
		: 0;

	return {
		totals: { ...row, turns, error_rate },
		latency: latency(db, range),
	};
}

function latency(db: Database, range: ObservabilityRange) {
	const durations = db
		.prepare<{ duration_ms: number }, Params>(
			`SELECT duration_ms FROM events
			WHERE type = 'request' AND duration_ms IS NOT NULL AND ${in_range('ts')}
			ORDER BY duration_ms`,
		)
		.all(bounds(range))
		.map((r) => r.duration_ms);

	if (!durations.length) return undefined;

	return {
		p50_ms: percentile(durations, 0.5),
		p95_ms: percentile(durations, 0.95),
	};
}

function days(
	db: Database,
	range: ObservabilityRange,
	turns: Map<number, number>,
): ObservabilityDay[] {
	const rows = db
		.prepare<{ day: number; cost: number }, Params>(
			`SELECT CAST((ts + $offset) / ${day_ms} AS INTEGER) AS day, sum(cost_usd) AS cost
			FROM events WHERE type <> 'side_request' AND cost_usd IS NOT NULL AND ${in_range('ts')} GROUP BY day`,
		)
		.all({ ...bounds(range), $offset: range.offset_ms ?? 0 });

	const costs = new Map(rows.map(({ day, cost }) => [day, cost]));

	return [...new Set([...costs.keys(), ...turns.keys()])]
		.sort((a, b) => a - b)
		.map((day) => ({
			day: day_name(day),
			cost_usd: costs.get(day) ?? 0,
			turns: turns.get(day) ?? 0,
		}));
}

type SessionQuery = Pick<SessionsFilter, 'workspace' | 'limit'>;

function session_rows(
	db: Database,
	range: ObservabilityRange,
	filter: SessionQuery = {},
	turns = turn_counts(db, range, filter.workspace).by_session,
) {
	const { params, workspace_sql } = report_scope(
		range,
		filter.workspace,
	);

	params.$limit =
		filter.limit === undefined
			? -1
			: Math.max(0, Math.floor(filter.limit));

	return db
		.prepare<Omit<ObservabilitySession, 'turns'>, Params>(
			`SELECT ${session_columns} FROM events WHERE type <> 'side_request' AND ${in_range('ts')}${workspace_sql}
			GROUP BY workspace, session_id ORDER BY last_at DESC LIMIT $limit`,
		)
		.all(params)
		.map((row) => ({
			...row,
			turns: turns.get(session_key(row)) ?? 0,
		}));
}

function overview(
	db: Database,
	range: ObservabilityRange,
): ObservabilityOverview {
	const turns = turn_counts(db, range);

	return {
		...report_summary(db, range, turns.total),
		days: days(db, range, turns.by_day),
		slowest_tools: tools(db, range).tools.slice(0, slowest_count),
		recent_sessions: session_rows(
			db,
			range,
			{ limit: recent_session_count },
			turns.by_session,
		),
	};
}

export function observability_queries(db: Database) {
	return {
		summary: (range: ObservabilityRange) => report_summary(db, range),
		overview: (range: ObservabilityRange) => overview(db, range),
		sessions: (range: ObservabilityRange, filter?: SessionQuery) => ({
			sessions: session_rows(db, range, filter),
			workspaces: db
				.prepare<{ workspace: string }, Params>(
					`SELECT DISTINCT workspace FROM events WHERE type <> 'side_request' AND ${in_range('ts')} ORDER BY workspace`,
				)
				.all(bounds(range))
				.map((r) => r.workspace),
		}),
		tools: (range: ObservabilityRange) => ({
			...tools(db, range),
			scripts: script_metrics(db, range),
			failures: failures(db, range),
		}),
		failures: (range: ObservabilityRange) => failures(db, range),
	};
}
