import { setTimeout as delay } from 'node:timers/promises';
import { ProviderResponseError } from './provider-error.ts';
import type {
	AssistantMessage,
	ClassifierModel,
	JsonObject,
	Model,
	SimpleStreamOptions,
	Usage,
} from './types.ts';
import {
	is_object,
	is_string,
	type WireObject,
} from './wire-values.ts';

export class HttpError extends ProviderResponseError {
	declare readonly status: number;

	constructor(status: number, detail: string, payload: WireObject) {
		super(`HTTP ${status}: ${detail}`, payload, status);
	}
}

function retry_delay(headers: Headers | undefined, attempt: number) {
	const ms = headers?.get('retry-after-ms');

	if (ms && Number.isFinite(Number(ms))) return Number(ms);
	const seconds = headers?.get('retry-after');

	if (seconds) {
		if (Number.isFinite(Number(seconds)))
			return Number(seconds) * 1000;
		const date = Date.parse(seconds);

		if (Number.isFinite(date)) return Math.max(0, date - Date.now());
	}

	return 250 * 2 ** attempt;
}

async function failure(response: Response) {
	const data: unknown = await response.json().catch(() => undefined);
	const payload: WireObject = is_object(data) ? data : {};
	const error = payload.error;

	const detail =
		(is_object(error) ? error.message : error) ??
		payload.message ??
		response.statusText;

	return new HttpError(
		response.status,
		is_string(detail) ? detail : 'Provider request failed',
		payload,
	);
}

/** Socket failures Node fetch reports before a response, as the `cause` of a
 * `TypeError('fetch failed')`, or as the rejected error of a custom fetch.
 * `UND_ERR_SOCKET` is the cause of a real connection dropped by the server. */
const TRANSIENT_CODES = new Set([
	'ECONNRESET',
	'ECONNABORTED',
	'ECONNREFUSED',
	'ETIMEDOUT',
	'EPIPE',
	'ENOTFOUND',
	'EAI_AGAIN',
	'UND_ERR_SOCKET',
]);

function transient_transport_failure(
	error: Error,
	signal: AbortSignal | undefined,
) {
	// An aborted attempt is the caller's answer, not something to try again.
	if (signal?.aborted) return false;

	const source = error.cause ?? error;

	return (
		is_object(source) &&
		is_string(source.code) &&
		TRANSIENT_CODES.has(source.code)
	);
}

/** Milliseconds to wait before the next attempt, or undefined when the server
 * asks for longer than `maxRetryDelayMs`. */
function backoff_delay(
	headers: Headers | undefined,
	attempt: number,
	options: SimpleStreamOptions,
) {
	const ms = retry_delay(headers, attempt);

	return options.maxRetryDelayMs && ms > options.maxRetryDelayMs
		? undefined
		: ms;
}

/** The hook sees the provider payload, not a generic chat context. Retry only
 * transient status responses and transport failures that happen before any
 * response exists, so no streamed output has been delivered. */
export async function post_json<T>(
	url: string,
	body: T,
	headers: Record<string, string>,
	model: Model | ClassifierModel,
	options: SimpleStreamOptions,
) {
	const request_headers = new Headers({
		'content-type': 'application/json',
		...model.headers,
		...headers,
	});

	for (const [name, value] of Object.entries(options.headers ?? {})) {
		if (value === null) request_headers.delete(name);
		else request_headers.set(name, value);
	}

	const payload =
		model.type === 'classifier' ||
		!options.onPayload ||
		!is_object(body)
			? body
			: ((await options.onPayload?.(body, model)) ?? body);

	let serialized = JSON.stringify(payload);

	if (
		model.api === 'anthropic-messages' &&
		is_object(payload) &&
		'betas' in payload &&
		Array.isArray(payload.betas)
	) {
		const { betas, ...rest } = payload;

		const features = new Set([
			...(request_headers.get('anthropic-beta')?.split(/,\s*/) ?? []),
			...betas,
		]);

		if (features.size)
			request_headers.set('anthropic-beta', [...features].join(','));
		serialized = JSON.stringify(rest);
	}

	const retries = options.maxRetries ?? 2;

	for (let attempt = 0; ; attempt++) {
		options.signal?.throwIfAborted();

		const lifetime = options.timeoutMs
			? AbortSignal.timeout(options.timeoutMs)
			: undefined;

		const signal =
			lifetime && options.signal
				? AbortSignal.any([lifetime, options.signal])
				: (lifetime ?? options.signal);

		let response: Response;

		try {
			response = await (options.fetch ?? fetch)(url, {
				method: 'POST',
				headers: request_headers,
				body: serialized,
				signal,
			});
		} catch (error) {
			const ms =
				error instanceof Error &&
				transient_transport_failure(error, signal)
					? backoff_delay(undefined, attempt, options)
					: undefined;

			if (attempt >= retries || ms === undefined) throw error;
			await delay(ms, undefined, { signal: options.signal });
			continue;
		}

		if (model.type !== 'classifier')
			await options.onResponse?.(
				{
					status: response.status,
					headers: Object.fromEntries(response.headers),
				},
				model,
			);

		if (response.ok) return response;

		if (
			attempt >= retries ||
			!(
				response.status === 408 ||
				response.status === 409 ||
				response.status === 429 ||
				response.status >= 500
			)
		)
			throw await failure(response);
		const ms = backoff_delay(response.headers, attempt, options);

		if (ms === undefined) throw await failure(response);
		await response.body?.cancel();
		await delay(ms, undefined, { signal: options.signal });
	}
}

/** Accept split UTF-8, CR/LF boundaries, SSE comments and multi-line data. */
export async function* sse(response: Response, signal?: AbortSignal) {
	if (!response.ok) throw await failure(response);

	if (!response.body) throw new Error('Empty streaming response');

	const reader = response.body
		.pipeThrough(new TextDecoderStream())
		.getReader();

	const abort = () => {
		void reader.cancel(signal?.reason).catch(() => {});
	};

	signal?.addEventListener('abort', abort, { once: true });

	let pending = '',
		event = '',
		data: string[] = [];

	try {
		for (;;) {
			signal?.throwIfAborted();
			const { value, done } = await reader.read();
			signal?.throwIfAborted();
			pending += value ?? '';
			let start = 0;

			for (let i = 0; i < pending.length; i++) {
				if (pending[i] !== '\n' && pending[i] !== '\r') continue;

				if (!done && pending[i] === '\r' && i + 1 === pending.length)
					break;
				const line = pending.slice(start, i);

				if (pending[i] === '\r' && pending[i + 1] === '\n') i++;
				start = i + 1;

				if (!line && data.length)
					yield {
						event: event || 'message',
						data: data.join('\n'),
					};

				if (!line) {
					event = '';
					data = [];
				} else if (line.startsWith('event:'))
					event = line.slice(6).trimStart();
				else if (line.startsWith('data:'))
					data.push(line.slice(5).replace(/^ /, ''));
			}

			pending = pending.slice(start);

			if (done) break;
		}
	} finally {
		signal?.removeEventListener('abort', abort);
		await reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}

export function reply_for(model: Model): AssistantMessage {
	return {
		role: 'assistant',
		api: model.api,
		model: model.id,
		provider: model.provider,
		content: [],
		timestamp: Date.now(),
		stopReason: 'stop',
		usage: {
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
		},
	};
}

export function set_usage(
	reply: { usage: Usage },
	model: Model | ClassifierModel,
	tokens: Pick<Usage, 'input' | 'output'> & Partial<Usage>,
) {
	const {
		input,
		output,
		cacheRead: read = 0,
		cacheWrite: write = 0,
	} = tokens;

	const rates =
		model.cost.tiers
			?.filter((t) => input + read + write > t.inputTokensAbove)
			.sort((a, b) => b.inputTokensAbove - a.inputTokensAbove)[0] ??
		model.cost;

	const long_write = tokens.cacheWrite1h ?? 0;

	const image_tokens =
		model.cost.imageOutput === undefined
			? 0
			: Math.min(output, tokens.imageOutput ?? output);

	const cost = {
		input: (input * rates.input) / 1e6,
		output:
			((output - image_tokens) * rates.output +
				image_tokens * (model.cost.imageOutput ?? 0)) /
			1e6,
		cacheRead: (read * rates.cacheRead) / 1e6,
		cacheWrite:
			((write - long_write) * rates.cacheWrite +
				long_write * rates.input * 2) /
			1e6,
		total: 0,
	};

	cost.total =
		cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
	reply.usage = {
		...tokens,
		input,
		output,
		cacheRead: read,
		cacheWrite: write,
		totalTokens: input + output + read + write,
		cost: tokens.cost ?? cost,
	};
}

export function parse_args(raw: string): JsonObject {
	const value = JSON.parse(raw);

	if (!is_object(value))
		throw new Error('Expected a JSON object for tool arguments');

	return value;
}

/** The parsed tool-call arguments, plus the raw text when it did not parse. */
export interface FinishedArguments {
	arguments: JsonObject;
	arguments_error?: string;
}

/** The final parse of one tool call's argument text. */
export function finished_arguments(text: string): FinishedArguments {
	if (text.trim() === '') return { arguments: {} };

	try {
		return { arguments: parse_args(text) };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : String(error);

		return {
			arguments: {},
			arguments_error: `${message}\n\nReceived arguments:\n${text}`,
		};
	}
}
