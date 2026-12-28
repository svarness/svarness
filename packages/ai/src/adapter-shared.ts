// Request facts and small decisions the HTTP adapters share: prompt cache
// retention and cache keys, thinking token budgets and per-request sampling
// parameters. Each adapter keeps its own protocol conversion and wire shapes.

import type {
	CacheRetention,
	SimpleStreamOptions,
	ThinkingBudgets,
	ThinkingLevel,
} from './types.ts';
import type { WireObject } from './wire-values.ts';

/**
 * Prompt cache retention for one request: the request's own value, else
 * `PI_CACHE_RETENTION=long`, else `fallback`. A provider that also reads
 * `process.env` passes its own lookup as `read_env`.
 */
export function cache_retention<F extends CacheRetention | undefined>(
	options: SimpleStreamOptions,
	fallback: F,
	read_env?: (name: string) => string | undefined,
): CacheRetention | F {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	const configured = read_env
		? read_env('PI_CACHE_RETENTION')
		: options.env?.PI_CACHE_RETENTION;

	return configured === 'long' ? 'long' : fallback;
}

/** OpenAI's limit on `prompt_cache_key`. */
const max_prompt_cache_key_length = 64;

/** `key` cut to the provider's limit, counted in characters, not bytes. */
export function clamp_prompt_cache_key(key: string): string {
	const characters = Array.from(key);

	return characters.length <= max_prompt_cache_key_length
		? key
		: characters.slice(0, max_prompt_cache_key_length).join('');
}

/** A thinking level that names a token budget. */
type BudgetLevel = keyof ThinkingBudgets;

/** Thinking token budgets when the caller does not supply `thinkingBudgets`. */
const default_thinking_budgets: Record<BudgetLevel, number> = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
};

/** The budget key for a thinking level: `xhigh` and `max` share `high`. */
export function budget_level(level: ThinkingLevel): BudgetLevel {
	return level === 'minimal' || level === 'low' || level === 'medium'
		? level
		: 'high';
}

/** The token budget for one level: the caller's override, else the default. */
export function thinking_budget(
	level: ThinkingLevel,
	budgets: ThinkingBudgets | undefined,
): number {
	const key = budget_level(level);

	return budgets?.[key] ?? default_thinking_budgets[key];
}

const minimum_answer_tokens = 1024;
const minimum_anthropic_thinking_tokens = 1024;

/** Claude's manual thinking budget shares the reply limit with the answer. */
export function anthropic_thinking_budget(
	level: ThinkingLevel,
	budgets: ThinkingBudgets | undefined,
	max_tokens: number,
): number | undefined {
	const budget = Math.min(
		thinking_budget(level, budgets),
		max_tokens - minimum_answer_tokens,
	);

	return budget >= minimum_anthropic_thinking_tokens
		? budget
		: undefined;
}

/** Per-request sampling parameters, merged into the body last so they win. */
export function apply_sampling(
	body: WireObject,
	options: SimpleStreamOptions,
): void {
	if (options.samplingParams !== undefined)
		Object.assign(body, options.samplingParams);
}
