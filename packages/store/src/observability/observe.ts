import { user_turn_index } from '@svarness/core';
import type { ChatMessage, ChatModel } from '@svarness/domain';
import type { ObservabilityStore } from './index.ts';
import { response_ranges } from './response.ts';

export type ObservedScope = {
	workspace: string;
	ordinal_offset?: number;
	session: () => string | undefined;
	messages: () => readonly ChatMessage[];
};

export function observe_model(
	model: ChatModel,
	{ observability: store }: { observability?: ObservabilityStore },
	{ workspace, session, messages, ordinal_offset = 0 }: ObservedScope,
): ChatModel {
	if (!store) return model;

	return {
		...model,
		outcome(turn_ordinal, outcome) {
			store.record_outcome(
				{ workspace, session_id: session() ?? '' },
				turn_ordinal,
				outcome,
			);
			model.outcome?.(turn_ordinal, outcome);
		},
		async reply(input) {
			const where = { workspace, session_id: session() ?? '' };
			const recorded = response_ranges(messages, store.redact);
			const scripts = new Map<string, number>();

			// Steering appends messages during a reply; text deltas don't change the turn.
			let length = -1;
			let ordinal = ordinal_offset;

			function turn_ordinal() {
				const history = messages();

				if (history.length !== length) {
					length = history.length;
					ordinal =
						ordinal_offset + Math.max(0, user_turn_index(history));
				}

				return ordinal;
			}

			try {
				await model.reply({
					...input,
					on_prompt(prompt) {
						if (turn_ordinal() === 0)
							store.preview_prompt(where.session_id, prompt);
						input.on_prompt?.(prompt);
					},
					trace_script: (parent_call_id) => (name) => {
						const ordinal = scripts.get(parent_call_id);

						if (ordinal === undefined || input.signal.aborted) return;
						const call_id = crypto.randomUUID();
						const started_at = Date.now();

						store.record(where, ordinal, {
							type: 'tool_start',
							call_id,
							name,
							parent_call_id,
						});

						return (is_error) => {
							if (
								!scripts.has(parent_call_id) ||
								input.signal.aborted
							)
								return;
							store.record(where, ordinal, {
								type: 'tool_end',
								call_id,
								name,
								started_at,
								ended_at: Date.now(),
								is_error,
								result_bytes: 0,
							});
						};
					},
					on_event(event) {
						const ordinal = turn_ordinal();

						if (
							event.type === 'tool_start' &&
							event.name === 'codemode'
						)
							scripts.set(event.call_id, ordinal);

						if (event.type === 'tool_end')
							scripts.delete(event.call_id);
						store.record(where, ordinal, recorded(event));
						input.on_event(event);
					},
				});
			} finally {
				scripts.clear();
				store.end_turn(where);
			}
		},
	};
}
