import type {
	ChatMessage,
	Compaction,
	ContextMeter,
	RequestRecord,
	TraceSpan,
} from '../index.ts';

export const warn_percent = 80;

export const request_context = (
	r: Pick<
		TraceSpan,
		'input_tokens' | 'cache_read_tokens' | 'cache_write_tokens'
	>,
) =>
	(r.input_tokens ?? 0) +
	(r.cache_read_tokens ?? 0) +
	(r.cache_write_tokens ?? 0);

export function message_request({
	telemetry,
	saved_request,
}: ChatMessage): ChatMessage['saved_request'] {
	return (
		saved_request ??
		telemetry?.requests.findLast(
			(request) => !request.error && request_context(request) > 0,
		)
	);
}

export function locate_request(messages: readonly ChatMessage[]) {
	for (let index = messages.length - 1; index >= 0; index--) {
		const request = message_request(messages[index]);

		if (request) return { index, request };
	}
}

export const last_request = (messages: readonly ChatMessage[]) =>
	locate_request(messages)?.request;

export function context_consumption(
	request: RequestRecord | TraceSpan | undefined,
	compaction?: Pick<Compaction, 'created_at' | 'tokens_after'>,
) {
	const window = request?.context_window;
	const timestamp = request?.ended_at ?? undefined;

	const estimated =
		compaction && compaction.created_at >= (timestamp ?? 0);

	return {
		used: estimated
			? compaction.tokens_after
			: request && request_context(request),
		window: window && window > 0 ? window : undefined,
		timestamp: estimated ? compaction.created_at : timestamp,
		estimated,
	};
}

export function context_gauge(
	used: number,
	window: number,
	scale = 1,
): ContextMeter {
	const fraction = used / window;

	return {
		used,
		window,
		percent: Math.round(fraction * (100 * scale)) / scale,
		warn: fraction * 100 >= warn_percent,
	};
}

export function context_meter(
	messages: readonly ChatMessage[],
	request = last_request(messages),
): ContextMeter | undefined {
	const { used, window } = context_consumption(
		request,
		messages.findLast((m) => m.compaction)?.compaction,
	);

	if (!window || used === undefined) return undefined;

	return context_gauge(used, window);
}
