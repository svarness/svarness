import type { Conversation } from '@svarness/core';
import { untrack } from 'svelte';
import { createSubscriber } from 'svelte/reactivity';
import type { AppServices } from '../services.ts';
import type { SessionStores } from './services.svelte.ts';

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
			report.active =
				observability?.active_usage({ workspace, session_id: id }) ??
				null;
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
