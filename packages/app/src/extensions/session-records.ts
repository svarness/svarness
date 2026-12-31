import { export_turn } from '@svarness/core';
import { redact_text } from '@svarness/local';
import { duration_text, trace_turns } from '@svarness/presentation';
import {
	model_history_text,
	redaction_snapshot,
} from '@svarness/store';
import type { CommandSession } from './session.ts';

export function session_records(
	host: CommandSession,
	signal: AbortSignal,
	check: () => void,
) {
	const { chat } = host;

	const redact = (text: string) =>
		chat.redact?.(text) ?? redact_text(text).text;

	return {
		redact,
		can_write() {
			check();

			return chat.can_write;
		},
		async allow_run(reason: string) {
			check();

			if (!chat.can_run || !host.trust) return false;
			const allowed = await host.trust.allow(reason, signal);
			check();

			return allowed;
		},
		model_history() {
			check();
			const workspace = host.services?.workspace ?? host.cwd;

			if (workspace && host.log)
				return redact(
					model_history_text(host.log.model_history(workspace)),
				);
		},
		turns() {
			check();
			const mask = redaction_snapshot(chat.redact ?? redact);
			const title = host.services?.session_title()?.title;

			return {
				phase: chat.phase,
				title: title && mask(title),
				turns: chat.turns.map(
					({ index, user_text, changes_applied }) => ({
						turn: index + 1,
						prompt: mask(user_text),
						changes_applied,
					}),
				),
			};
		},
		export_turn(turn: number) {
			check();

			return export_turn(chat, turn, check);
		},
		trace() {
			check();
			const trace = host.trace?.();

			if (!trace) return;

			return {
				capped: trace.capped,
				turns: Array.from(
					trace_turns(trace),
					({ run, label, running }) => ({
						turn: parseInt(label, 10),
						label,
						running,
						started_at: run.started_at,
						failures: run.failures,
						reverted: run.reverted,
						spans: run.spans.map((span) => ({
							id: span.id,
							kind: span.kind,
							name: redact(span.name),
							model: span.model && redact(span.model),
							started_at: span.started_at,
							ended_at: span.ended_at,
							duration:
								span.duration_ms === null
									? null
									: duration_text(span.duration_ms),
							failed: span.failed,
							interrupted: span.interrupted,
							exit_code: span.exit_code,
						})),
					}),
				),
			};
		},
	};
}
