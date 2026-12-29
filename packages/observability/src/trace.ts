import { request_totals } from '@svarness/core';
import type {
	SessionTrace,
	ToolScope,
	TracePrompt,
	TraceRawEvent,
	TraceRun,
	TraceSpan,
	TraceSpanDetail,
	UsageSummary,
} from '@svarness/domain';
import { revision_reader, type Database } from '@svarness/sqlite';
import * as v from 'valibot';
import {
	no_request,
	type EventColumns,
	type EventSummary,
} from './columns.ts';
import { redaction_snapshot, type Redact } from './payload.ts';
import { raw_event, search_events } from './raw-events.ts';
import type { Where } from './rows.ts';

export const max_trace_events = 5000;

type Row = EventSummary & {
	id: number;
	workspace: string;
	turn_id: string;
	turn_ordinal: number;
	parent_id: number | null;
	tool_scope: ToolScope | null;
	context_window: number | null;
	response_model: string | null;
	revert_kind: TraceRun['reverted'];
};

const columns = `id, workspace, turn_id, turn_ordinal, ts, type, provider, model, call_id,
	tool_name, tool_scope, is_error, error_text, exit_code, duration_ms, input_tokens,
	output_tokens, cache_read_tokens, cache_write_tokens, cost_usd,
	CASE WHEN type = 'tool_start' AND json_valid(payload_json) THEN
		CASE WHEN json_extract(payload_json, '$.parent_call_id') IS NOT NULL THEN (
			SELECT parent.id FROM events parent WHERE parent.turn_id = events.turn_id
			AND parent.session_id = events.session_id AND parent.sequence < events.sequence
			AND parent.type = 'tool_start' AND parent.tool_name = 'codemode'
			AND parent.call_id = json_extract(events.payload_json, '$.parent_call_id')
			ORDER BY parent.sequence DESC LIMIT 1
		) END
	END AS parent_id,
	CASE WHEN type = 'request' AND json_valid(payload_json) THEN json_extract(payload_json, '$.context_window') END AS context_window,
	CASE WHEN type = 'request' AND json_valid(payload_json) THEN json_extract(payload_json, '$.response_model') END AS response_model,
	CASE WHEN type = 'revert' AND json_valid(payload_json) THEN json_extract(payload_json, '$.kind') END AS revert_kind`;

type AgentLinks = (call: string | null) => readonly string[];

const started_at = (row: Row) => row.ts - (row.duration_ms ?? 0);

function span_from_rows(
	first: Row,
	row = first,
	children?: AgentLinks,
): TraceSpan {
	const shared = {
		id: first.id,
		started_at: started_at(row),
		ended_at: row.type === 'tool_start' ? null : row.ts,
		duration_ms: row.duration_ms,
		failed: row.is_error === 1,
		error_text: row.error_text,
		exit_code: row.exit_code,
		child_sessions: [],
	};

	if (row.type === 'check')
		return {
			...shared,
			...no_request,
			kind: 'check',
			name: 'check',
			...(row.is_error === null && { interrupted: true }),
		};

	if (row.type !== 'request')
		return {
			...shared,
			...no_request,
			kind: 'tool',
			name: row.tool_name ?? 'tool',
			...(row.tool_scope && { tool_scope: row.tool_scope }),
			...(first.parent_id && { parent_id: first.parent_id }),
			child_sessions: children?.(row.call_id) ?? [],
		};

	const model = row.model ?? 'model';
	const response = row.response_model;

	return {
		...shared,
		kind: 'request',
		name:
			v.is(v.string(), response) && response && response !== row.model
				? `${model} → ${response}`
				: model,
		provider: row.provider,
		model: row.model,
		...(row.error_text === 'Request stopped.' && {
			interrupted: true,
		}),
		...(v.is(v.number(), row.context_window) && {
			context_window: row.context_window,
		}),
		input_tokens: row.input_tokens,
		output_tokens: row.output_tokens,
		cache_read_tokens: row.cache_read_tokens,
		cache_write_tokens: row.cache_write_tokens,
		cost_usd: row.cost_usd,
	};
}

function event_times(rows: readonly Row[]) {
	return {
		started_at: Math.min(...rows.map(started_at)),
		ended_at: Math.max(...rows.map((r) => r.ts)),
	};
}

function run_of(
	turn_id: string,
	rows: readonly Row[],
	children?: AgentLinks,
): TraceRun {
	const work = rows.filter(
		(r) => r.type !== 'check' && r.type !== 'revert',
	);

	const starts = new Set<string>();
	const ends = new Map<string, Row>();

	for (const row of work)
		if (row.call_id && row.type === 'tool_start')
			starts.add(row.call_id);
		else if (row.call_id && row.type === 'tool_end')
			ends.set(row.call_id, row);

	const spans: TraceSpan[] = [];

	for (const row of rows) {
		const { type, call_id } = row;

		if (type === 'tool_start') {
			if (call_id)
				spans.push(span_from_rows(row, ends.get(call_id), children));
		} else if (type === 'tool_end') {
			if (!call_id || !starts.has(call_id))
				spans.push(span_from_rows(row, row, children));
		} else if (type !== 'revert') spans.push(span_from_rows(row));
	}

	spans.sort((a, b) => a.started_at - b.started_at || a.id - b.id);

	const { rounds, input_tokens, output_tokens, cost_usd } =
		request_totals(spans.filter((s) => s.kind === 'request'));

	// A capped trace can retain a check without its turn's work.
	const timed = work.length
		? work
		: rows.filter((r) => r.type === 'check');

	return {
		turn_id,
		...event_times(timed),
		spans,
		requests: rounds,
		tools: spans.filter((s) => s.tool_scope === 'direct').length,
		nested_tools: spans.filter((s) => s.tool_scope === 'nested')
			.length,
		failures: spans.filter((s) => s.failed).length,
		reverted:
			rows.findLast((r) => r.type === 'revert')?.revert_kind ?? null,
		input_tokens,
		output_tokens,
		cost_usd,
	};
}

export function session_trace(
	db: Database,
	session_id: string,
	limit = max_trace_events,
	agents?: (workspace: string) => AgentLinks,
): SessionTrace {
	const newest = db
		.prepare<Row, [string, number]>(
			`SELECT ${columns} FROM events WHERE session_id = ?
			ORDER BY id DESC LIMIT ?`,
		)
		.all(session_id, limit + 1);

	const capped = newest.length > limit;
	const rows = newest.slice(0, limit).reverse();
	const by_run = Map.groupBy(rows, (row) => row.turn_id);
	const by_prompt = new Map<number, TraceRun[]>();
	const workspace = rows.at(-1)?.workspace ?? null;
	const children = workspace ? agents?.(workspace) : undefined;

	for (const [turn_id, held] of by_run) {
		if (held.every((r) => r.type === 'revert')) continue;

		const ordinal = held[0].turn_ordinal;
		const runs = by_prompt.get(ordinal) ?? [];
		runs.push(run_of(turn_id, held, children));
		by_prompt.set(ordinal, runs);
	}

	const prompts: TracePrompt[] = [...by_prompt]
		.map(([ordinal, runs]) => ({
			ordinal,
			runs: runs.sort((a, b) => a.started_at - b.started_at),
		}))
		.sort((a, b) => a.ordinal - b.ordinal);

	const runs = prompts.flatMap((p) => p.runs);
	const timed = rows.filter((row) => row.type !== 'revert');

	return {
		session_id,
		workspace,
		...(timed.length
			? event_times(timed)
			: { started_at: null, ended_at: null }),
		prompts,
		events: rows.map((row) => ({
			id: row.id,
			ts: row.ts,
			ordinal: row.turn_ordinal,
			type: row.type,
			name: row.tool_name ?? row.model ?? row.revert_kind ?? row.type,
			failed: row.is_error === 1,
		})),
		failures: runs.reduce((sum, run) => sum + run.failures, 0),
		last_event: rows.at(-1)?.id ?? 0,
		capped,
	};
}

type DetailRow = Row & EventColumns & { sequence: number };

const detail_columns = `${columns}, sequence, payload_json, truncated`;

const payload_schema = v.object({
	arguments: v.optional(
		v.pipe(
			v.unknown(),
			v.transform((value) =>
				v.is(v.string(), value)
					? value
					: JSON.stringify(value, null, 2),
			),
		),
	),
	output: v.optional(v.string()),
	command: v.optional(v.string()),
	stop_reason: v.optional(v.string()),
	response_model: v.optional(v.string()),
});

function event_row(db: Database, session: string, id: number) {
	return db
		.prepare<DetailRow, [number, string]>(
			`SELECT ${detail_columns} FROM events WHERE id = ? AND session_id = ?`,
		)
		.get(id, session);
}

function paired_rows(db: Database, session: string, row: DetailRow) {
	if (
		!row.call_id ||
		(row.type !== 'tool_end' && row.type !== 'tool_start')
	)
		return [row];
	const start = row.type === 'tool_start';

	const partner = db
		.prepare<DetailRow>(
			`SELECT ${detail_columns} FROM events
			WHERE session_id = ? AND turn_id = ? AND call_id = ? AND type = ?
			AND sequence ${start ? '>' : '<'} ? ORDER BY sequence ${start ? 'ASC' : 'DESC'} LIMIT 1`,
		)
		.get(
			session,
			row.turn_id,
			row.call_id,
			start ? 'tool_end' : 'tool_start',
			row.sequence,
		);

	if (!partner) return [row];

	return start ? [row, partner] : [partner, row];
}

export function span_detail(
	db: Database,
	session_id: string,
	id: number,
	redact: Redact = (text) => text,
): TraceSpanDetail | undefined {
	const row = event_row(db, session_id, id);

	if (!row || row.type === 'revert') return undefined;
	const rows = paired_rows(db, session_id, row);
	const events = rows.map((item) => raw_event(item, redact));
	const last = events.at(-1)!;
	const parsed = v.safeParse(payload_schema, last.payload);
	const stored = parsed.success ? parsed.output : {};

	return {
		...span_from_rows(rows[0], rows.at(-1)),
		id,
		workspace: row.workspace,
		events,
		turn_id: row.turn_id,
		turn_ordinal: row.turn_ordinal,
		call_id: last.call_id,
		arguments: stored.arguments ?? stored.command ?? null,
		output: stored.output ?? null,
		stop_reason: stored.stop_reason ?? null,
		response_model: stored.response_model,
		truncated: last.truncated,
	};
}

export function trace_reader(
	db: Database,
	flush: () => void,
	redact: Redact,
	active: (where: Where) => string | undefined,
) {
	const revision = revision_reader(db);

	// A pinned widget needs the current run, not a waterfall of every prior turn.
	const usage = db.prepare<
		NonNullable<UsageSummary['active']>,
		[string, string, string, number]
	>(`
		SELECT count(*) FILTER (WHERE type = 'request') AS requests,
			coalesce(sum(input_tokens), 0) AS input_tokens,
			coalesce(sum(output_tokens), 0) AS output_tokens,
			coalesce(sum(cost_usd), 0) AS cost_usd
		FROM events WHERE turn_id = ?1 AND workspace = ?2 AND session_id = ?3
		HAVING count(*) > 0 AND NOT EXISTS (
			SELECT 1 FROM events WHERE workspace = ?2 AND session_id = ?3 LIMIT 1 OFFSET ?4
		)`);

	return {
		revision() {
			flush();

			return revision();
		},
		active_usage(where: Where) {
			const run = active(where);

			if (!run) return;
			flush();

			return usage.get(
				run,
				where.workspace,
				where.session_id,
				max_trace_events,
			);
		},
		current_request_run(
			workspace: string,
			session: string,
			ordinal: number,
		) {
			return db
				.prepare<{ run: string | null }>(`
				SELECT CASE WHEN type = 'request' THEN turn_id END AS run
				FROM events WHERE workspace = ? AND session_id = ? AND turn_ordinal = ?
				AND (type = 'request' OR (type = 'revert' AND CASE WHEN json_valid(payload_json)
					THEN json_extract(payload_json, '$.kind') = 'rewind' ELSE true END))
				ORDER BY id DESC LIMIT 1`)
				.get(workspace, session, ordinal)?.run;
		},
		trace(
			session_id: string,
			agents?: (workspace: string) => AgentLinks,
		) {
			flush();

			const trace = session_trace(
				db,
				session_id,
				max_trace_events,
				agents,
			);

			if (trace.workspace !== null) {
				const id = active({ session_id, workspace: trace.workspace });

				if (id) trace.active_turn = id;
			}

			return trace;
		},
		span(session_id: string, id: number) {
			flush();

			return span_detail(
				db,
				session_id,
				id,
				redaction_snapshot(redact),
			);
		},
		event(session_id: string, id: number): TraceRawEvent | undefined {
			flush();
			const row = event_row(db, session_id, id);

			return row && raw_event(row, redaction_snapshot(redact));
		},
		search_events(session_id: string, query: string) {
			flush();

			return search_events(
				db,
				session_id,
				query,
				max_trace_events,
				redaction_snapshot(redact),
			);
		},
	};
}
