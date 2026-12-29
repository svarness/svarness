export type UsageScope = 'session' | 'workspace';

export type UsageDetail = 'totals' | 'by_model';

export const empty_request_usage = () => ({
	input_tokens: 0,
	output_tokens: 0,
	cache_read_tokens: 0,
	cache_write_tokens: 0,
	cost_usd: 0,
});

export type RequestUsage = ReturnType<typeof empty_request_usage>;

export type TokenTotals = Omit<
	RequestUsage,
	'cache_read_tokens' | 'cache_write_tokens'
>;

export type TraceUsage = { [K in keyof RequestUsage]: number | null };

export type UsageTotals = TokenTotals & {
	turns: number;
	requests: number;
	tools: number;
	tool_errors: number;
	cache_read_tokens: number;
	duration_ms: number;
};

export type ToolUsage = {
	name: string;
	calls: number;
	errors: number;
	avg_ms: number;
};

export type AgentUsage = Omit<UsageTotals, 'tool_errors'> & {
	name: string;
	detail?: string;
};

export type UsageSummary = {
	totals: UsageTotals;
	/** Saved totals exclude the running turn. Null means its usage is unavailable. */
	active?: (TokenTotals & { requests: number }) | null;
	tools: ToolUsage[];
	side?: SideUsage[];
	agents?: AgentUsage[];
};

export type SideUsage = TokenTotals &
	Pick<UsageTotals, 'requests' | 'cache_read_tokens'> & {
		kind: string;
	};
