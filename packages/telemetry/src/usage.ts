import type {
	AgentUsage,
	SideUsage,
	ToolUsage,
	UsageDetail,
	UsageSummary,
	UsageTotals,
} from '@svarness/domain';
import type { Database } from '@svarness/sqlite';

type ModelUsage = {
	provider: string | null;
	model: string | null;
	cache_write_tokens: number;
	cost_usd: number;
};

export type UsageReport = UsageSummary & { models?: ModelUsage[] };

type UsageBindings = [workspace: string, sessions: string | null];

const selected = `workspace = ?1 AND
	(?2 IS NULL OR session_id IN (SELECT value FROM json_each(?2)))`;

const usage_rows = `
	SELECT session_id, turn_ordinal, requests, tools, tool_errors, duration_ms,
		input_tokens, output_tokens, cache_read_tokens, cost_usd
	FROM turn_usage WHERE ${selected}
	UNION ALL
	SELECT session_id, NULL, 0, 0, 0, 0,
		input_tokens, output_tokens, cache_read_tokens, cost_usd
	FROM side_requests WHERE ${selected}`;

const totals_sql = `
	count(turn_ordinal) AS turns,
	coalesce(sum(requests), 0) AS requests,
	coalesce(sum(tools), 0) AS tools,
	coalesce(sum(tool_errors), 0) AS tool_errors,
	coalesce(sum(input_tokens), 0) AS input_tokens,
	coalesce(sum(output_tokens), 0) AS output_tokens,
	coalesce(sum(cache_read_tokens), 0) AS cache_read_tokens,
	coalesce(sum(cost_usd), 0) AS cost_usd,
	coalesce(sum(duration_ms), 0) AS duration_ms`;

export function usage_reader(db: Database) {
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
		WITH requests AS (
			SELECT provider, model, cache_write_tokens, cost_usd
			FROM model_requests WHERE ${selected}
			UNION ALL
			SELECT provider, model, cache_write_tokens, cost_usd
			FROM side_requests WHERE ${selected}
		)
		SELECT provider, model, sum(cache_write_tokens) AS cache_write_tokens,
			sum(cost_usd) AS cost_usd
		FROM requests GROUP BY provider, model ORDER BY cost_usd DESC, provider, model`);

	const tools = db.prepare<ToolUsage, UsageBindings>(`
		SELECT name, count(*) AS calls, sum(is_error) AS errors,
			floor(avg(ended_at - started_at) + 0.5) AS avg_ms
		FROM tool_calls WHERE ${selected}
		GROUP BY name ORDER BY calls DESC, name LIMIT 5`);

	const by_kind = db.prepare<SideUsage, UsageBindings>(`
		SELECT kind, count(*) AS requests,
			sum(input_tokens) AS input_tokens, sum(output_tokens) AS output_tokens,
			sum(cache_read_tokens) AS cache_read_tokens, sum(cost_usd) AS cost_usd
		FROM side_requests WHERE ${selected}
		GROUP BY kind ORDER BY kind`);

	return function usage(
		workspace: string,
		session?: string,
		agents: readonly Pick<
			AgentUsage,
			'id' | 'name' | 'parent'
		>[] = [],
		detail?: UsageDetail,
	) {
		const scope: UsageBindings = [
			workspace,
			session === undefined
				? null
				: JSON.stringify([session, ...agents.map((a) => a.id)]),
		];

		const query = agents.length && detail !== 'totals' ? team : total;

		const [{ position: _, ...totals }, ...rows] = query.all(...scope);

		const summary: UsageReport = { totals, tools: [] };

		if (detail === 'totals') return summary;

		if (detail === 'by_model') summary.models = models.all(...scope);

		if (rows.length)
			summary.agents = rows.map((row) => {
				const { position, tool_errors: _, ...usage } = row;

				return { ...agents[position - 1], ...usage };
			});
		const side = by_kind.all(...scope);

		if (side.length) summary.side = side;
		summary.tools = tools.all(...scope);

		return summary;
	};
}
