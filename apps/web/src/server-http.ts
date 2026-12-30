import type {
	ContextBreakdown,
	DashboardContext,
	EvalReport,
	ObservabilityOverview,
	ObservabilitySessions,
	ObservabilityTools,
	SessionTrace,
	TraceRawEvent,
	TraceSpanDetail,
} from '@svarness/domain';

const base_headers = {
	'cache-control': 'no-store',
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'no-referrer',
	'cross-origin-resource-policy': 'same-origin',
	'content-security-policy':
		"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export function respond(
	body: BodyInit,
	status: number,
	type: string,
	extra: Record<string, string> = {},
) {
	return new Response(body, {
		status,
		headers: { ...base_headers, 'content-type': type, ...extra },
	});
}

export const text = (message: string, status: number) =>
	respond(message + '\n', status, 'text/plain; charset=utf-8');

type DashboardData =
	| ContextBreakdown
	| DashboardContext
	| EvalReport[]
	| ObservabilityOverview
	| ObservabilitySessions
	| ObservabilityTools
	| SessionTrace
	| TraceRawEvent
	| TraceSpanDetail
	| number[]
	| null;

export const json = (value: DashboardData) =>
	respond(JSON.stringify(value), 200, 'application/json');
