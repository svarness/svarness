import type { TurnOutcome } from '@svarness/domain';
import type { Database } from '../db.ts';
import { no_values, type EventColumns } from './columns.ts';
import {
	clip,
	max_error_chars,
	stored_payload,
	type Redact,
} from './payload.ts';
import { run_finder, type row_writer, type Where } from './rows.ts';

export function outcome_columns(
	outcome: TurnOutcome,
	redact: Redact,
	now = Date.now(),
): EventColumns {
	if (outcome.type === 'revert') {
		const { type: _, ...record } = outcome;

		return {
			...no_values,
			ts: now,
			type: 'revert',
			payload_json: stored_payload(
				record,
				undefined,
				undefined,
				redact,
			).json,
		};
	}

	const payload = stored_payload(
		{
			command: redact(outcome.command),
			status: outcome.status,
			exit_code: outcome.exit_code ?? undefined,
		},
		undefined,
		outcome.output,
		redact,
	);

	const failed = outcome.status === 'failed';
	const finished: 0 | 1 = failed ? 1 : 0;

	return {
		...no_values,
		ts: outcome.ended_at,
		type: 'check',
		payload_json: payload.json,
		truncated: payload.truncated ? 1 : 0,
		is_error: outcome.status === 'aborted' ? null : finished,
		error_text: failed
			? clip(redact(outcome.output), max_error_chars)
			: null,
		exit_code: outcome.exit_code,
		duration_ms: outcome.ended_at - outcome.started_at,
	};
}

export function outcome_recorder(
	db: Database,
	redact: Redact,
	now: () => number,
	flush: () => void,
	write: ReturnType<typeof row_writer>,
) {
	const find_run = run_finder(db);

	return (
		where: Where,
		turn_ordinal: number,
		outcome: TurnOutcome,
	) => {
		flush();
		const run = find_run(where, turn_ordinal);

		if (!run) return;
		write([
			{
				...where,
				...outcome_columns(outcome, redact, now()),
				turn_id: run.turn_id,
				turn_ordinal,
				sequence: run.next,
			},
		]);
	};
}
