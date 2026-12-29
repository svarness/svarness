import { createSubscriber } from 'svelte/reactivity';
import type { AppServices } from '../services.ts';
import type { SessionStores } from './services.svelte.ts';

export function session_reports(
	{ history, telemetry, observability }: SessionStores,
	workspace: string,
	current: () => string,
	flush: () => void,
) {
	const usage: AppServices['usage'] = (scope, detail) => {
		flush();
		const id = scope === 'session' ? current() : undefined;

		const agents =
			id === undefined
				? []
				: history.agent_descendants(workspace, id);

		return telemetry.usage(workspace, id, agents, detail);
	};

	if (!observability) return { usage };

	const follow = createSubscriber((update) =>
		observability.on_trace_change((id) => {
			if (id === current()) update();
		}),
	);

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
