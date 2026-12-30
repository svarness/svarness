import type { RequestUsage, TokenTotals } from './usage.ts';

export type ObservabilityRange = {
	from: number;
	to: number;
	offset_ms?: number;
};

export const observability_ranges = [
	'24h',
	'7d',
	'30d',
	'all',
] as const;

export type ObservabilityRangeName =
	(typeof observability_ranges)[number];

export const default_observability_range =
	'7d' satisfies ObservabilityRangeName;

export type ToolScope = 'direct' | 'nested';

type ToolCounts = {
	tool_calls: number;
	tool_errors: number;
	nested_tool_calls: number;
	nested_tool_errors: number;
};

export type ObservabilityTotals = RequestUsage &
	ToolCounts & {
		sessions: number;
		turns: number;
		requests: number;
		error_rate: number;
	};

export type ObservabilityDay = {
	day: string;
	cost_usd: number;
	turns: number;
};

export type ObservabilityTool = {
	name: string;
	label?: string;
	calls: number;
	errors: number;
	p50_ms: number;
	p95_ms: number;
	max_ms: number;
	total_ms: number;
};

export type ObservabilitySession = TokenTotals &
	ToolCounts & {
		session_id: string;
		title?: string;
		model?: string | null;
		workspace: string;
		turns: number;
		first_at: number;
		last_at: number;
	};

export type ObservabilityFailure = {
	ts: number;
	workspace: string;
	session_id: string;
	turn_id: string;
	call_id: string;
	span_id: number;
	tool_scope: ToolScope;
	tool_name: string;
	label?: string | null;
	error_text: string;
	exit_code: number | null;
};

export type ObservabilityOverview = {
	totals: ObservabilityTotals;
	latency?: { p50_ms: number; p95_ms: number };
	days: ObservabilityDay[];
	slowest_tools: ObservabilityTool[];
	recent_sessions: ObservabilitySession[];
};

export type SessionsFilter = {
	search?: string;
	workspace?: string;
	limit?: number;
};

export type ObservabilitySessions = {
	sessions: ObservabilitySession[];
	workspaces: string[];
};

export type ObservabilityScripts = {
	/** Completed scripts with recorded metrics, not all direct codemode calls. */
	runs: number;
	succeeded_with_failures: number;
	queue_ms: number;
	startup_ms: number;
	reused: number;
	input_bytes: number;
	output_bytes: number;
};

export type ObservabilityTools = {
	scripts?: ObservabilityScripts;
	tools: ObservabilityTool[];
	nested_tools: ObservabilityTool[];
	failures: ObservabilityFailure[];
};

export type EvalAttempt = {
	case: string;
	model: string;
	attempt: number;
	passed: boolean;
	checks: {
		name: string;
		passed: boolean;
		exit_code: number | null;
	}[];
	cost_usd: number;
	duration_ms: number;
	input_tokens: number;
	output_tokens: number;
	rounds: number;
	error?: string;
	session_id?: string;
};

export type EvalReport = {
	file: string;
	started_at: number;
	suite_hash?: string;
	skill?: string;
	thinking?: string;
	models: {
		model: string;
		runs: number;
		passes: number;
		all_pass_rate: number;
		check_pass_rate: number;
		cost_usd: number;
		cost_per_pass_usd?: number;
		mean_duration_ms: number;
	}[];
	runs: EvalAttempt[];
};

export type ObservabilityReports = {
	overview(range: ObservabilityRange): ObservabilityOverview;
	sessions(
		range: ObservabilityRange,
		filter?: SessionsFilter,
	): ObservabilitySessions;
	tools(range: ObservabilityRange): ObservabilityTools;
};
