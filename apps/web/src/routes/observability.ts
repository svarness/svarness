import {
	default_observability_range,
	observability_ranges,
	type EvalReport,
	type ObservabilityRange,
	type ObservabilityReports,
} from '@svarness/domain';
import {
	is_observability_range,
	observability_range,
} from '@svarness/rules';
import { json, text } from '../server-http.ts';

export const observability_api_prefix = '/api/observability/';

export type DashboardReports = ObservabilityReports & {
	evals(range: ObservabilityRange): Promise<EvalReport[]>;
};

export async function observability_route(
	reports: DashboardReports,
	url: URL,
	now = Date.now(),
) {
	const view = url.pathname.slice(observability_api_prefix.length);

	const chosen =
		url.searchParams.get('range') ?? default_observability_range;

	if (!is_observability_range(chosen))
		return text(
			`range must be ${observability_ranges.join(', ')}.`,
			400,
		);

	const range = observability_range(chosen, now);

	try {
		switch (view) {
			case 'overview':
				return json(reports.overview(range));
			case 'sessions':
				return json(
					reports.sessions(range, {
						search: url.searchParams.get('q') ?? undefined,
						workspace: url.searchParams.get('workspace') ?? undefined,
					}),
				);
			case 'evals':
				return json(await reports.evals(range));
			case 'tools':
				return json(reports.tools(range));
			default:
				return text('Not found.', 404);
		}
	} catch {
		return text('The observability log could not be read.', 503);
	}
}
