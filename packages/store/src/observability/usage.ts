import type {
	AgentUsage,
	SideUsage,
	ToolUsage,
	UsageDetail,
	UsageSummary,
	UsageTotals,
} from '@svarness/domain';
import type { Database } from '../db.ts';

type ModelUsage = {
	provider: string | null;
	model: string | null;
	cache_write_tokens: number;
	cost_usd: number;
};

export type UsageReport = UsageSummary & { models?: ModelUsage[] };

type UsageBindings = [
	workspace: string,
	sessions: string | null,
	active: string | null,
];

const selected_side = `workspace = ?1 AND
	(?2 IS NULL OR session_id IN (SELECT value FROM json_each(?2)))`;

const selected_turns = `${selected_side} AND
	(?3 IS NULL OR turn_id NOT IN (SELECT value FROM json_each(?3)))`;

const usage_rows = `
	SELECT session_id, turn_id, requests, tools, tool_errors,
		max(0, ended_at - started_at) AS duration_ms,
		input_tokens, output_tokens, cache_read_tokens, cost_usd
	FROM turn_spans WHERE ${selected_turns}
	UNION ALL
	SELECT session_id, NULL, 0, 0, 0, 0,
		coalesce(input_tokens, 0), coalesce(output_tokens, 0),
		coalesce(cache_read_tokens, 0), coalesce(cost_usd, 0)
	FROM events WHERE type = 'side_request' AND ${selected_side}`;

const totals_sql = `
	count(turn_id) AS turns,
	coalesce(sum(requests), 0) AS requests,
	coalesce(sum(tools), 0) AS tools,
	coalesce(sum(tool_errors), 0) AS tool_errors,
	coalesce(sum(input_tokens), 0) AS input_tokens,
	coalesce(sum(output_tokens), 0) AS output_tokens,
	coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
	coalesce(sum(cost_usd), 0) AS cost_usd,
	coalesce(sum(duration_ms), 0) AS duration_ms`;

export function usage_store(
	db: Database,
	flush: () => void,
	active_turns: () => readonly string[],
) {
	type Row = UsageTotals & { position: number };

	const total = db.prepare<Row, UsageBindings>(
		`SELECT 0 AS position, ${totals_sql} FROM (${usage_rows})`,
	);

	const team = db.prepare<Row, UsageBindings>(`
		WITH usage AS MATERIALIZED (${usage_rows})
		SELECT 0 AS position, ${totals_sql} FROM usage
		UNION ALL
		SELECT key AS position, ${totals_sql}
		FROM json_each(?2) LEFT JOIN usage ON session_id = value
		WHERE key > 0 GROUP BY key ORDER BY position`);

	const models = db.prepare<ModelUsage, UsageBindings>(`
		SELECT provider, model,
			coalesce(sum(cache_write_tokens), 0) AS cache_write_tokens,
			coalesce(sum(cost_usd), 0) AS cost_usd
		FROM events
		WHERE (type = 'request' AND ${selected_turns})
			OR (type = 'side_request' AND ${selected_side})
		GROUP BY provider, model ORDER BY cost_usd DESC, provider, model`);

	const tools = db.prepare<ToolUsage, UsageBindings>(`
		SELECT tool_name AS name, count(*) AS calls,
			coalesce(sum(is_error), 0) AS errors,
			floor(avg(duration_ms) + 0.5) AS avg_ms
		FROM events
		WHERE type = 'tool_end' AND tool_scope = 'direct' AND ${selected_turns}
		GROUP BY tool_name ORDER BY calls DESC, tool_name LIMIT 5`);

	const by_kind = db.prepare<
		SideUsage,
		[workspace: string, sessions: string | null]
	>(`
		SELECT tool_name AS kind, count(*) AS requests,
			coalesce(sum(input_tokens), 0) AS input_tokens,
			coalesce(sum(output_tokens), 0) AS output_tokens,
			coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
			coalesce(sum(cost_usd), 0) AS cost_usd
		FROM events
		WHERE type = 'side_request' AND ${selected_side}
		GROUP BY tool_name ORDER BY tool_name`);

	const single_request = db.prepare<
		{
			started_at: number;
			ended_at: number;
			model: string | null;
			provider: string | null;
		},
		[string, string, number]
	>(`SELECT ts - coalesce(duration_ms, 0) AS started_at, ts AS ended_at, model, provider
		FROM events
		WHERE workspace = ? AND session_id = ? AND turn_ordinal = ? AND type = 'request'
		LIMIT 2`);

	const forget_events = db.prepare(
		`DELETE FROM events
		WHERE workspace = ? AND session_id = ? AND turn_ordinal >= ? AND type <> 'side_request'`,
	);

	const drop_session_events = db.prepare(
		'DELETE FROM events WHERE workspace = ? AND session_id = ?',
	);

	const drop_session_deliveries = db.prepare(
		'DELETE FROM message_deliveries WHERE workspace = ? AND session_id = ?',
	);

	const read_counts = db.prepare<
		{
			events: number;
			requests: number;
			tools: number;
			side_requests: number;
		},
		[]
	>(`SELECT
		count(*) AS events,
		coalesce(sum(type = 'request'), 0) AS requests,
		coalesce(sum(type = 'tool_end' AND tool_scope = 'direct'), 0) AS tools,
		coalesce(sum(type = 'side_request'), 0) AS side_requests
	FROM events`);

	const drop_session = db.transaction(
		(workspace: string, session_id: string) => {
			drop_session_events.run(workspace, session_id);
			drop_session_deliveries.run(workspace, session_id);
		},
	);

	return {
		usage(
			workspace: string,
			session?: string,
			agents: readonly Pick<
				AgentUsage,
				'id' | 'name' | 'parent'
			>[] = [],
			detail?: UsageDetail,
		): UsageReport {
			const active = active_turns();

			if (!active.length) flush();

			const scope: UsageBindings = [
				workspace,
				session === undefined
					? null
					: JSON.stringify([session, ...agents.map((a) => a.id)]),
				active.length ? JSON.stringify(active) : null,
			];

			const query =
				agents.length && detail !== 'totals' ? team : total;

			const [{ position: _, ...totals }, ...rows] = query.all(
				...scope,
			);

			const summary: UsageReport = { totals, tools: [] };

			if (detail === 'totals') return summary;

			if (detail === 'by_model')
				summary.models = models.all(...scope);

			if (rows.length)
				summary.agents = rows.map((row) => {
					const { position, tool_errors: _, ...usage } = row;

					return { ...agents[position - 1], ...usage };
				});

			const side = by_kind.all(scope[0], scope[1]);

			if (side.length) summary.side = side;
			summary.tools = tools.all(...scope);

			return summary;
		},
		only_request(workspace: string, session: string, turn: number) {
			flush();
			const rows = single_request.all(workspace, session, turn);

			return rows.length === 1 ? rows[0] : undefined;
		},
		forget(workspace: string, session_id: string, from_turn: number) {
			flush();
			forget_events.run(workspace, session_id, from_turn);
		},
		remove_session(workspace: string, session_id: string) {
			flush();
			drop_session(workspace, session_id);
		},
		counts() {
			flush();

			return read_counts.get()!;
		},
	};
}
