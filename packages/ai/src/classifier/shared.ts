/**
 * Shared pieces for the classifier APIs.
 *
 * Every family posts one JSON body, checks the answers it asked for and prices
 * the token counts the provider reports. A failure comes back as a result with
 * no answers and a `stopReason`, never as a rejection: the host records a
 * failed side request instead of losing the turn that asked for it.
 */
import type {
	ClassifierContext,
	ClassifierModel,
	ClassifierResult,
	SimpleStreamOptions,
	Usage,
} from '../types.ts';
import {
	is_boolean,
	is_number,
	is_object,
	type WireObject,
} from '../wire-values.ts';
import { HttpError, post_json, set_usage } from '../wire.ts';

/** One classifier api implementation. */
export type ClassifierFamily = (
	model: ClassifierModel,
	context: ClassifierContext,
	options: SimpleStreamOptions,
) => Promise<ClassifierResult>;

/** `<baseUrl>/<path>`, ignoring trailing slashes on the configured base URL. */
export function endpoint(base_url: string, path: string): string {
	return `${base_url.replace(/\/+$/u, '')}/${path}`;
}

export function empty_usage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0,
		},
	};
}

/** The result envelope a family fills in as its request proceeds. */
export function result_for(model: ClassifierModel): ClassifierResult {
	return {
		api: model.api,
		provider: model.provider,
		model: model.id,
		answers: {},
		stopReason: 'stop',
		timestamp: Date.now(),
	};
}

/**
 * An error result for a model no family claims, shaped like the failures the
 * families return so the runtime only has one result shape to log.
 */
export function unsupported(
	model: ClassifierModel,
): ClassifierResult {
	return {
		...result_for(model),
		stopReason: 'error',
		errorMessage: `Unsupported classifier API: ${model.api}`,
	};
}

/**
 * Runs one classifier request, turning a throw into a failed result with no
 * answers. `options.signal` is the only thing that separates an abort from an
 * error; a request cancelled there leaves `aborted` for the host to record.
 */
export async function finish(
	result: ClassifierResult,
	options: SimpleStreamOptions,
	work: () => Promise<void>,
	error_text: (cause: unknown) => string,
): Promise<ClassifierResult> {
	try {
		await work();
	} catch (cause) {
		result.answers = {};
		result.stopReason = options.signal?.aborted ? 'aborted' : 'error';
		result.errorMessage = error_text(cause);
	}

	return result;
}

/**
 * `"<label> error (<status>): <detail>"` for an HTTP failure, and the error's
 * own message otherwise, so a transport complaint stays readable.
 */
export function describe_error(
	cause: unknown,
	label: string,
): string {
	if (cause instanceof HttpError) {
		const detail = cause.message.replace(/^HTTP \d+: /u, '');

		return detail
			? `${label} error (${cause.status}): ${detail}`
			: `${label} error (${cause.status})`;
	}

	if (cause instanceof Error)
		return cause.message || `${label} error`;

	return `${label} error: ${String(cause)}`;
}

/** A count or score the provider reported, when it reported a finite one. */
export function required_number<T>(
	label: string,
	value: T,
	field: string,
): number {
	if (!is_number(value))
		throw new Error(`${label} returned an invalid ${field}`);

	return value;
}

/** A probability or confidence: a number a caller can compare. */
export function unit_interval<T>(
	label: string,
	value: T,
	field: string,
): number {
	const number = required_number(label, value, field);

	if (number < 0 || number > 1)
		throw new Error(
			`${label} returned out-of-range ${field}: ${number}`,
		);

	return number;
}

function token_count<T>(value: T): number {
	return is_number(value) && value > 0 ? value : 0;
}

/** Prices token counts through the shared catalog cost rules. */
export function priced_usage(
	model: ClassifierModel,
	tokens: Pick<
		Usage,
		'input' | 'output' | 'cacheRead' | 'cacheWrite'
	>,
): Usage {
	const holder = { usage: empty_usage() };

	set_usage(holder, model, tokens);

	return holder.usage;
}

/** A count the provider reported, or undefined when the field is absent. */
function reported_count<T>(value: T): number | undefined {
	return is_number(value) && value >= 0 ? value : undefined;
}

/**
 * Usage from the `{ input_tokens, output_tokens }` object the System One and
 * Decisions APIs report. `input_tokens_details.cached_tokens` and
 * `cache_write_tokens` are part of `input_tokens`, so they are split out of it.
 * A missing or malformed usage object leaves the result unpriced rather than
 * failing a request that already answered.
 */
export function token_usage<T>(
	value: T,
	model: ClassifierModel,
): Usage | undefined {
	if (!is_object(value)) return undefined;

	if (
		value.input_tokens === undefined &&
		value.output_tokens === undefined
	)
		return undefined;

	const total_input = token_count(value.input_tokens);
	const output = token_count(value.output_tokens);

	const details = is_object(value.input_tokens_details)
		? value.input_tokens_details
		: undefined;

	const cache_read = Math.min(
		token_count(details?.cached_tokens),
		total_input,
	);

	const cache_write = Math.min(
		token_count(details?.cache_write_tokens),
		total_input - cache_read,
	);

	return priced_usage(model, {
		input: total_input - cache_read - cache_write,
		output,
		cacheRead: cache_read,
		cacheWrite: cache_write,
	});
}

/**
 * Usage from the canonical `{ input, output, cacheRead, cacheWrite,
 * totalTokens, cost }` object a decision backend reports. A cost with a numeric
 * `total` is the billed amount; otherwise the catalog prices the counts.
 */
export function canonical_usage<T>(
	value: T,
	model: ClassifierModel,
): Usage | undefined {
	if (!is_object(value)) return undefined;

	const reported_cost = is_object(value.cost)
		? value.cost
		: undefined;

	const billed = reported_count(reported_cost?.total);

	const has_tokens =
		is_number(value.input) || is_number(value.output);

	if (!has_tokens && billed === undefined) return undefined;

	const usage = priced_usage(model, {
		input: token_count(value.input),
		output: token_count(value.output),
		cacheRead: token_count(value.cacheRead),
		cacheWrite: token_count(value.cacheWrite),
	});

	const total = reported_count(value.totalTokens);
	const reasoning = reported_count(value.reasoning);
	const image_output = reported_count(value.imageOutput);

	if (total !== undefined) usage.totalTokens = total;

	if (reasoning !== undefined) usage.reasoning = reasoning;

	if (image_output !== undefined) usage.imageOutput = image_output;

	if (reported_cost && billed !== undefined) {
		const provider_cost = {
			input: token_count(reported_cost.input),
			output: token_count(reported_cost.output),
			cacheRead: token_count(reported_cost.cacheRead),
			cacheWrite: token_count(reported_cost.cacheWrite),
			total: billed,
		};

		if (is_boolean(reported_cost.totalFromProvider))
			usage.cost = {
				...provider_cost,
				totalFromProvider: reported_cost.totalFromProvider,
			};
		else usage.cost = provider_cost;
	}

	return usage;
}

/**
 * One classifier POST: bearer auth, provider headers, `options.headers` last,
 * then the parsed JSON object. The payload hook and the response hook are chat
 * concerns in `wire.ts`, which leaves a classifier model's body as it built it.
 */
export async function post_classifier<T>(
	label: string,
	url: string,
	model: ClassifierModel,
	body: T,
	options: SimpleStreamOptions,
	extra_headers: Record<string, string> = {},
): Promise<WireObject> {
	if (!options.apiKey)
		throw new Error(`No API key for provider: ${model.provider}`);

	const response = await post_json(
		url,
		body,
		{ authorization: `Bearer ${options.apiKey}`, ...extra_headers },
		model,
		options,
	);

	const parsed: unknown = await response
		.json()
		.catch(() => undefined);

	if (!is_object(parsed))
		throw new Error(`${label} returned an unexpected response`);

	return parsed;
}
