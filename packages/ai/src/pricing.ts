import type { ModelCost, ModelCostRates } from './types.ts';

// Public holidays during DeepSeek's weekday peaks (both fall within
// the same calendar day in China and UTC). Dates are YYYYMMDD.
// https://www.gov.cn/zhengce/content/202511/content_7047090.htm
// https://www.gov.cn/zhengce/zhengceku/202611/content_7085102.htm
const holidays = [
	[20260101, 20260103],
	[20260215, 20260223],
	[20260404, 20260406],
	[20260501, 20260505],
	[20260619, 20260621],
	[20260925, 20260927],
	[20261001, 20261007],
	[20270101, 20270103],
	[20270205, 20270213],
	[20270403, 20270405],
	[20270501, 20270505],
	[20270609, 20270609],
	[20270915, 20270915],
	[20271001, 20271007],
];

// https://api-docs.deepseek.com/quick_start/pricing
function deepseek_peak(timestamp: number) {
	const date = new Date(timestamp);
	const day = date.getUTCDay();
	const hour = date.getUTCHours();

	if (day === 0 || day === 6) return false;

	if (!((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10)))
		return false;

	const key =
		date.getUTCFullYear() * 10000 +
		(date.getUTCMonth() + 1) * 100 +
		date.getUTCDate();

	return !holidays.some(([start, end]) => key >= start && key <= end);
}

export function usage_rates(
	cost: ModelCost,
	prompt: number,
	timestamp: number,
): ModelCostRates {
	if (cost.schedule === 'deepseek' && deepseek_peak(timestamp))
		return {
			input: cost.input * 2,
			output: cost.output * 2,
			cacheRead: cost.cacheRead * 2,
			cacheWrite: cost.cacheWrite,
		};

	return (
		cost.tiers
			?.filter((tier) => prompt > tier.inputTokensAbove)
			.sort((a, b) => b.inputTokensAbove - a.inputTokensAbove)[0] ??
		cost
	);
}
