import { error_text } from '@svarness/core';
import type { ReplyEvent, ToolScope } from '@svarness/domain';
import type { Database } from '@svarness/sqlite';
import { apply_schema, read_sql } from '@svarness/sqlite';
import { event_columns } from './columns.ts';
import { delivery_reader, delivery_writer } from './deliveries.ts';
import { model_history } from './model-history.ts';
import { outcome_recorder } from './outcomes.ts';
import { redaction_snapshot, type Redact } from './payload.ts';
import { observability_queries } from './queries.ts';
import { event_count, pruner } from './retention.ts';
import {
	label_writer,
	row_writer,
	session_key,
	type LoggedEvent,
	type Where,
} from './rows.ts';
import { trace_reader } from './trace.ts';

const observability_schema = read_sql(
	new URL('./schema.sql', import.meta.url),
);

const eval_runs = read_sql(
	new URL('./migrations/002-eval-runs.sql', import.meta.url),
);

const turn_outcomes = read_sql(
	new URL('./migrations/003-turn-outcomes.sql', import.meta.url),
);

const turn_span_times = read_sql(
	new URL('./migrations/004-turn-span-times.sql', import.meta.url),
);

const deliveries = read_sql(
	new URL('./migrations/005-message-deliveries.sql', import.meta.url),
);

const tool_accounting = read_sql(
	new URL('./migrations/006-tool-accounting.sql', import.meta.url),
);

export { observe_mail, type Delivery } from './deliveries.ts';

export type { EvalLabel } from './rows.ts';

export { observe_model, type ObservedScope } from './observe.ts';

export {
	max_error_chars,
	max_payload_chars,
	redaction_snapshot,
} from './payload.ts';

export { percentile } from './queries.ts';

export { matched_response } from './response.ts';

export type { Redact } from './payload.ts';

export {
	model_history_text,
	type ModelHistory,
} from './model-history.ts';

export type ObservabilityStore = ReturnType<
	typeof open_observability
>;

export const retention_days = 14;

export const retention_events = 100_000;

const flush_at = 100;

export type ObservabilityOptions = {
	redact: Redact;
	on_error?: (message: string) => void;
	days?: number;
	events?: number;
	now?: () => number;
};

function log_writer<Args extends unknown[], Result>(
	write: (...args: Args) => Result,
	on_error: ObservabilityOptions['on_error'],
) {
	return (...args: Args) => {
		try {
			return write(...args);
		} catch (error) {
			on_error?.(error_text(error));
		}
	};
}

export const prompt_preview_limit = 8000;

function prompt_previews(redact: Redact) {
	const previews = new Map<string, string>();
	const capacity = 16;

	return {
		preview_prompt(session: string, prompt: string) {
			previews.delete(session);

			if (!session) return;

			try {
				const preview = redact(prompt).slice(0, prompt_preview_limit);

				if (previews.size >= capacity)
					previews.delete(previews.keys().next().value!);
				previews.set(session, preview);
			} catch {}
		},
		prompt_preview: (session: string) => previews.get(session),
	};
}

function active_runs() {
	const turns = new Map<
		string,
		{
			ordinal: number;
			id: string;
			sequence: number;
			nested: Set<string>;
		}
	>();

	return {
		current: (where: Where) => turns.get(session_key(where))?.id,
		next(where: Where, ordinal: number, event: ReplyEvent) {
			const session = session_key(where);
			let turn = turns.get(session);

			if (turn?.ordinal !== ordinal) {
				turn = {
					ordinal,
					id: crypto.randomUUID(),
					sequence: 0,
					nested: new Set(),
				};
				turns.set(session, turn);
			}

			let tool_scope: ToolScope | undefined;

			if (
				event.type === 'tool_start' &&
				event.parent_call_id !== undefined
			)
				turn.nested.add(event.call_id);

			if (event.type === 'tool_end')
				tool_scope = turn.nested.delete(event.call_id)
					? 'nested'
					: 'direct';

			return {
				tool_scope,
				turn_id: turn.id,
				turn_ordinal: ordinal,
				sequence: turn.sequence++,
			};
		},
		end(where?: Where) {
			if (where) turns.delete(session_key(where));
			else turns.clear();
		},
	};
}

export function open_observability(
	db: Database,
	{
		redact,
		on_error,
		days = retention_days,
		events = retention_events,
		now = Date.now,
	}: ObservabilityOptions,
) {
	apply_schema(
		db,
		'observability',
		6,
		observability_schema + deliveries + tool_accounting,
		[
			{ version: 2, sql: eval_runs },
			{ version: 3, sql: turn_outcomes },
			{ version: 4, sql: turn_span_times },
			{ version: 5, sql: deliveries },
			{ version: 6, sql: tool_accounting },
		],
	);

	const listeners = new Set<(session: string) => void>();

	function changed(session: string) {
		for (const notify of listeners) notify(session);
	}

	const write = row_writer(db);
	const write_batch = log_writer(write, on_error);
	const recorded_columns = log_writer(event_columns, on_error);
	const prune = pruner(db, days, events, now);
	let buffer: LoggedEvent[] = [];

	const runs = active_runs();

	function flush() {
		const rows = buffer;
		buffer = [];

		if (rows.length) write_batch(rows);
	}

	const reader = trace_reader(db, flush, redact, runs.current);
	let ended = 0;

	const record_outcome = log_writer(
		outcome_recorder(db, redact, now, flush, write),
		on_error,
	);

	return {
		...observability_queries(db),
		record_delivery: log_writer(delivery_writer(db, now), on_error),
		delivery_report: delivery_reader(db, flush),
		model_history: (workspace: string) =>
			model_history(db, workspace, redaction_snapshot(redact)),
		...prompt_previews(redact),
		redact,
		on_trace_change(notify: (session: string) => void) {
			listeners.add(notify);

			return () => listeners.delete(notify);
		},
		event_total: () => event_count(db),
		record(where: Where, turn_ordinal: number, event: ReplyEvent) {
			const columns = recorded_columns(event, redact, now);

			if (!columns) return;
			buffer.push({
				...where,
				...columns,
				...runs.next(where, turn_ordinal, event),
			});

			if (columns.type === 'tool_end' || buffer.length >= flush_at)
				flush();
			changed(where.session_id);
		},
		flush,
		record_outcome(...args: Parameters<typeof record_outcome>) {
			record_outcome(...args);
			changed(args[0].session_id);
		},
		label_eval_run: log_writer(label_writer(db, now), on_error),
		eval_sessions() {
			flush();

			const rows = db
				.prepare<{ session_id: string }>(
					'SELECT DISTINCT session_id FROM events JOIN eval_runs USING (session_id)',
				)
				.all();

			return new Set(rows.map((row) => row.session_id));
		},
		end_turn(where?: Where) {
			flush();

			runs.end(where);
			ended++;

			if (where) changed(where.session_id);
		},
		...reader,
		revision: () => reader.revision() + ended,
		prune,
	};
}
