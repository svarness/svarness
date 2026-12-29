import type { Conversation } from '@svarness/core';
import type { SessionTrace } from '@svarness/domain';
import { untrack } from 'svelte';
import { createSubscriber } from 'svelte/reactivity';
import type { AppServices } from '../services.ts';
import type { SessionStores } from './services.svelte.ts';

function active_usage(trace?: SessionTrace) {
	if (!trace?.active_turn || trace.capped) return null;

	for (const prompt of trace.prompts) {
		const run = prompt.runs.find(
			(r) => r.turn_id === trace.active_turn,
		);

		if (run) {
			const { requests, input_tokens, output_tokens, cost_usd } = run;

			return { requests, input_tokens, output_tokens, cost_usd };
		}
	}

	return null;
}

export function session_reports(
	{ history, telemetry, observability }: SessionStores,
	workspace: string,
	current: () => string,
	flush: () => void,
	chat: Pick<Conversation, 'phase'>,
) {
	const follow = createSubscriber((update) =>
		observability?.on_trace_change((id) => {
			if (id === current()) update();
		}),
	);

	const usage: AppServices['usage'] = (scope, detail) => {
		untrack(flush);
		const id = scope === 'session' ? current() : undefined;

		const agents =
			id === undefined
				? []
				: history.agent_descendants(workspace, id);

		const report = telemetry.usage(workspace, id, agents, detail);

		if (id !== undefined && chat.phase === 'replying') {
			follow();
			report.active = active_usage(observability?.trace(id));
		}

		return report;
	};

	if (!observability) return { usage };

	const { summary, tools } = observability;

	return {
		usage,
		observability: { summary, tools },
		record_delivery: observability.record_delivery,
		trace() {
			follow();

			return observability.trace(current());
		},
		trace_span: (id: number) => observability.span(current(), id),
	};
}
