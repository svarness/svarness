import {
	day_ms,
	observability_ranges,
	type ObservabilityRange,
	type ObservabilityRangeName,
	type ObservabilityTotals,
} from '../index.ts';

export const is_observability_range = (
	value: string,
): value is ObservabilityRangeName =>
	observability_ranges.some((range) => range === value);

export const is_overview_empty = ({
	turns,
	requests,
	tool_calls,
	nested_tool_calls,
}: ObservabilityTotals) =>
	!turns && !requests && !tool_calls && !nested_tool_calls;

const range_ms = {
	'24h': day_ms,
	'7d': 7 * day_ms,
	'30d': 30 * day_ms,
};

export function observability_range(
	name: ObservabilityRangeName,
	now: number,
	offset_ms = -new Date(now).getTimezoneOffset() * 60_000,
) {
	return {
		from: name === 'all' ? 0 : now - range_ms[name],
		to: now + 1,
		offset_ms,
	} satisfies ObservabilityRange;
}
