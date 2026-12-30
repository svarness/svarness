import type { UsageScope, UsageSummary } from '@svarness/domain';
import { createSubscriber } from 'svelte/reactivity';
import type { AppServices } from '../services.ts';
import type { SessionStores } from './services.svelte.ts';

export function session_reports(
	{ history, telemetry, observability }: SessionStores,
	workspace: string,
	current: () => string,
	prepare_usage: (scope: UsageScope) => UsageSummary['active'],
) {
	const usage: AppServices['usage'] = (scope, detail) => {
		const active = prepare_usage(scope);
		const id = scope === 'session' ? current() : undefined;

		const agents =
			id === undefined
				? []
				: history.agent_descendants(workspace, id);

		const report = telemetry.usage(workspace, id, agents, detail);

		if (active) report.active = active;

		return report;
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
