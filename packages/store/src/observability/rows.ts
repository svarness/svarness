import type { ToolScope } from '@svarness/domain';
import type { Database } from '../db.ts';
import type { StoredEventColumns } from './columns.ts';

export type Where = { workspace: string; session_id: string };

export const session_key = ({ workspace, session_id }: Where) =>
	`${workspace}\0${session_id}`;

export type LoggedEvent = Where &
	StoredEventColumns & {
		turn_id: string;
		turn_ordinal: number;
		sequence: number;
		tool_scope?: ToolScope;
	};

const insert_sql = `INSERT INTO events
	(workspace, session_id, turn_id, turn_ordinal, sequence, ts, type, provider, model,
	payload_json, truncated, call_id, tool_name, is_error, error_text, exit_code,
	duration_ms, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd, tool_scope)
	VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

export function row_writer(db: Database) {
	const insert = db.prepare(insert_sql);

	return db.transaction((rows: readonly LoggedEvent[]) => {
		for (const r of rows)
			insert.run(
				r.workspace,
				r.session_id,
				r.turn_id,
				r.turn_ordinal,
				r.sequence,
				r.ts,
				r.type,
				r.provider,
				r.model,
				r.payload_json,
				r.truncated,
				r.call_id,
				r.tool_name,
				r.is_error,
				r.error_text,
				r.exit_code,
				r.duration_ms,
				r.input_tokens,
				r.output_tokens,
				r.cache_read_tokens,
				r.cache_write_tokens,
				r.cost_usd,
				r.tool_scope ?? null,
			);
	});
}

export type EvalLabel = {
	session_id: string;
	eval_run_id: string;
	suite: string;
	case_name: string;
	attempt: number;
	model: string;
};

export function label_writer(db: Database, now: () => number) {
	const insert = db.prepare(`INSERT OR REPLACE INTO eval_runs
		(session_id, eval_run_id, suite, case_name, attempt, model, started_at)
		VALUES (?, ?, ?, ?, ?, ?, ?)`);

	return (l: EvalLabel) =>
		void insert.run(
			l.session_id,
			l.eval_run_id,
			l.suite,
			l.case_name,
			l.attempt,
			l.model,
			now(),
		);
}

export function run_finder(db: Database) {
	const find = db.prepare<
		{ turn_id: string; next: number },
		[string, string, number]
	>(`SELECT turn_id, max(sequence) + 1 AS next FROM events
		WHERE workspace = ? AND session_id = ? AND turn_ordinal = ?
		AND type <> 'side_request'
		GROUP BY turn_id ORDER BY max(id) DESC LIMIT 1`);

	return (where: Where, turn_ordinal: number) =>
		find.get(where.workspace, where.session_id, turn_ordinal);
}
