import { is_object } from './wire-values.ts';
// Response streams.
//
// `make_stream` owns the whole lifecycle of one response: the opening `start`
// event, the terminal `done`/`error` event, `result()`, and abort/error mapping.
// Producers (adapters, custom providers) only report content, so a producer
// that throws, returns a message without a stop reason, or never finishes the
// event list still yields a well-formed stream with a usable `result()`.
//
// `lazy_stream` wraps a stream that is produced asynchronously, such as one
// that waits for credential resolution first. It forwards the inner stream's
// events verbatim and ends with the inner result.
//
// Session resources are app-owned cleanups (extensions keep SQLite handles,
// watchers and the like). They are registered here and released by session id.

import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantStream,
	Emit,
	Model,
	StopReason,
	ToolCall,
	Usage,
} from './types.ts';
import { ProviderResponseError } from './provider-error.ts';
import { MissingProviderSdk } from './optional.ts';

/** Message recorded when a response is cut short by an abort signal. */
const aborted_text = 'Request was aborted';
const pending_text = 'Response ended without a stop reason.';

export type MakeStreamOptions = {
	/** Request signal. An abort after the producer resolves still ends as `aborted`. */
	signal?: AbortSignal;
};

function empty_usage(): Usage {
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

/** Empty reply for `model`, at `stopReason: 'pending'` until it finishes. */
export function empty_reply(model: Model): AssistantMessage {
	return {
		role: 'assistant',
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [],
		usage: empty_usage(),
		stopReason: 'pending',
		timestamp: Date.now(),
	};
}

/**
 * Error reply for `model`. Carries the message, zeroed usage and a timestamp so
 * every caller sees the same shape whether or not a request was made.
 */
export function failure_reply(
	model: Model,
	message: string,
	options: { abort?: boolean } = {},
): AssistantMessage {
	return {
		...empty_reply(model),
		stopReason: options.abort ? 'aborted' : 'error',
		errorMessage: message,
	};
}

function error_text(cause: unknown): string {
	if (cause instanceof Error) return cause.message || cause.name;

	return String(cause);
}

function is_abort_error(cause: unknown): boolean {
	return is_object(cause) && cause.name === 'AbortError';
}

/**
 * One response: a FIFO of events plus a result promise that resolves even when
 * nobody iterates, so `result()` alone is enough to run and read a response.
 */
class ResponseStream implements AssistantStream {
	#events: AssistantMessageEvent[] = [];
	#waiters: ((
		result: IteratorResult<AssistantMessageEvent>,
	) => void)[] = [];
	#closed = false;
	#result: Promise<AssistantMessage>;
	#settle!: (message: AssistantMessage) => void;

	constructor() {
		this.#result = new Promise<AssistantMessage>((resolve) => {
			this.#settle = resolve;
		});
	}

	push(event: AssistantMessageEvent) {
		if (this.#closed) return;

		const waiter = this.#waiters.shift();

		if (waiter) waiter({ value: event, done: false });
		else this.#events.push(event);

		if (event.type === 'done') this.#finish(event.message);
		else if (event.type === 'error') this.#finish(event.error);
	}

	end(message: AssistantMessage) {
		this.#finish(message);
	}

	#finish(message: AssistantMessage) {
		if (this.#closed) return;

		this.#closed = true;
		this.#settle(message);

		for (const waiter of this.#waiters.splice(0))
			waiter({ value: undefined, done: true });
	}

	#next(): Promise<IteratorResult<AssistantMessageEvent>> {
		const event = this.#events.shift();

		if (event) return Promise.resolve({ value: event, done: false });

		if (this.#closed)
			return Promise.resolve({
				value: undefined,
				done: true,
			});

		return new Promise((resolve) => {
			this.#waiters.push(resolve);
		});
	}

	[Symbol.asyncIterator](): AsyncIterator<AssistantMessageEvent> {
		return { next: () => this.#next() };
	}

	result(): Promise<AssistantMessage> {
		return this.#result;
	}
}

function last_index(
	content: AssistantMessage['content'],
	type: 'text' | 'thinking' | 'toolCall',
): number | undefined {
	for (let index = content.length - 1; index >= 0; index -= 1)
		if (content[index].type === type) return index;

	return undefined;
}

function without_pending(
	message: AssistantMessage,
): AssistantMessage {
	if (message.stopReason !== 'pending') return message;

	return {
		...message,
		stopReason: 'error',
		errorMessage: message.errorMessage ?? pending_text,
	};
}

function as_aborted(
	message: AssistantMessage,
	running: AssistantMessage,
): AssistantMessage {
	if (message.stopReason === 'aborted') return message;

	return {
		...message,
		// The producer may report the abort with a fresh reply; the content a
		// consumer already saw is still the truth about what arrived.
		content: message.content.length
			? message.content
			: running.content,
		stopReason: 'aborted',
		errorMessage: message.errorMessage ?? aborted_text,
	};
}

/**
 * Create the stream for one response. The producer reports content through
 * `emit` and returns the final message; `done`, `error`, `start` and `result()`
 * stay here. Events a producer sends without `partial` grow the running
 * message, so consumers always see the content so far; a `partial` the producer
 * does send is adopted unchanged.
 */
export function make_stream(
	model: Model,
	producer: (emit: Emit) => Promise<AssistantMessage>,
	options: MakeStreamOptions = {},
): AssistantStream {
	const stream = new ResponseStream();
	const signal = options.signal;
	let running = empty_reply(model);
	let closed = false;

	function finish(message: AssistantMessage) {
		if (closed) return;

		closed = true;

		const settled = without_pending(
			signal?.aborted === true
				? as_aborted(message, running)
				: message,
		);

		if (
			settled.stopReason === 'aborted' ||
			settled.stopReason === 'error'
		)
			stream.push({
				type: 'error',
				reason: settled.stopReason,
				error: settled,
			});
		else
			stream.push({
				type: 'done',
				// SAFETY: without_pending converts pending to error; aborts and errors use the branch above.
				reason: settled.stopReason as Extract<
					StopReason,
					'stop' | 'length' | 'toolUse' | 'deferred'
				>,
				message: settled,
			});

		stream.end(settled);
	}

	function emit(event: AssistantMessageEvent) {
		if (closed) return;

		// The producer reports content only; start and the terminal event are ours.
		if (
			event.type === 'start' ||
			event.type === 'done' ||
			event.type === 'error'
		)
			return;

		stream.push(absorb(event));
	}

	/** Grow the running message from one producer event. */
	function absorb(
		event: AssistantMessageEvent,
	): AssistantMessageEvent {
		if ('partial' in event && event.partial) {
			running = event.partial;

			return event;
		}

		const content = running.content;

		if (event.type === 'text_start') {
			const index = event.contentIndex ?? content.length;

			running = {
				...running,
				content: [...content, { type: 'text', text: '' }],
			};

			return { ...event, contentIndex: index, partial: running };
		}

		if (event.type === 'thinking_start') {
			const index = event.contentIndex ?? content.length;

			running = {
				...running,
				content: [...content, { type: 'thinking', thinking: '' }],
			};

			return { ...event, contentIndex: index, partial: running };
		}

		if (event.type === 'toolcall_start') {
			const index = event.contentIndex ?? content.length;

			running = {
				...running,
				content: [
					...content,
					{ type: 'toolCall', id: '', name: '', arguments: {} },
				],
			};

			return { ...event, contentIndex: index, partial: running };
		}

		if (
			event.type === 'text_delta' ||
			event.type === 'thinking_delta' ||
			event.type === 'toolcall_delta'
		) {
			const kind =
				event.type === 'text_delta'
					? 'text'
					: event.type === 'thinking_delta'
						? 'thinking'
						: 'toolCall';

			const found = event.contentIndex ?? last_index(content, kind);
			const index = found ?? content.length;
			const block = found === undefined ? undefined : content[found];
			let next = content;

			if (event.type === 'text_delta') {
				next =
					block?.type === 'text'
						? replace(content, index, {
								...block,
								text: block.text + event.delta,
							})
						: append(content, { type: 'text', text: event.delta });
			} else if (event.type === 'thinking_delta') {
				next =
					block?.type === 'thinking'
						? replace(content, index, {
								...block,
								thinking: block.thinking + event.delta,
							})
						: append(content, {
								type: 'thinking',
								thinking: event.delta,
							});
			} else {
				// Tool arguments arrive as raw JSON text; the block grows in place
				// and `toolcall_end` replaces it with the parsed call.
				next =
					block?.type === 'toolCall'
						? replace(content, index, block)
						: append(content, {
								type: 'toolCall',
								id: '',
								name: '',
								arguments: {},
							});
			}

			running = { ...running, content: next };

			return { ...event, contentIndex: index, partial: running };
		}

		if (event.type === 'text_end' || event.type === 'thinking_end') {
			const kind = event.type === 'text_end' ? 'text' : 'thinking';
			const found = event.contentIndex ?? last_index(content, kind);
			const index = found ?? content.length;
			const block = found === undefined ? undefined : content[found];

			running = {
				...running,
				content:
					kind === 'text'
						? block?.type === 'text'
							? replace(content, index, {
									...block,
									text: event.content,
								})
							: append(content, {
									type: 'text',
									text: event.content,
								})
						: block?.type === 'thinking'
							? replace(content, index, {
									...block,
									thinking: event.content,
								})
							: append(content, {
									type: 'thinking',
									thinking: event.content,
								}),
			};

			return { ...event, contentIndex: index, partial: running };
		}

		if (event.type === 'toolcall_end') {
			const found =
				event.contentIndex ?? last_index(content, 'toolCall');

			const index = found ?? content.length;
			const tool_call: ToolCall = event.toolCall;

			running = {
				...running,
				content:
					found === undefined
						? append(content, tool_call)
						: replace(content, index, tool_call),
			};

			return { ...event, contentIndex: index, partial: running };
		}

		return event;
	}

	stream.push({ type: 'start', partial: running });

	void (async () => {
		try {
			finish(await producer(emit));
		} catch (error) {
			const abort = signal?.aborted === true || is_abort_error(error);

			finish(
				abort
					? {
							...running,
							stopReason: 'aborted',
							errorMessage: aborted_text,
						}
					: {
							...running,
							stopReason: 'error',
							errorMessage: error_text(error),
							missing_sdk:
								error instanceof MissingProviderSdk
									? error.sdk
									: undefined,
							...(error instanceof ProviderResponseError && {
								http_status: error.status,
								error_kind: error.kind,
							}),
						},
			);
		}
	})();

	return stream;
}

function append(
	content: AssistantMessage['content'],
	block: AssistantMessage['content'][number],
): AssistantMessage['content'] {
	return [...content, block];
}

function replace(
	content: AssistantMessage['content'],
	index: number,
	block: AssistantMessage['content'][number],
): AssistantMessage['content'] {
	const next = content.slice();

	next[index] = block;

	return next;
}

/**
 * Wrap a stream that becomes available asynchronously, such as one waiting on
 * credential resolution. The inner stream owns its events; a setup failure
 * becomes an error reply here.
 */
export function lazy_stream(
	model: Model,
	setup: () => Promise<AssistantStream>,
	options: MakeStreamOptions = {},
): AssistantStream {
	const stream = new ResponseStream();
	const signal = options.signal;

	void (async () => {
		try {
			const inner = await setup();

			// A consumer that only awaits result() must not leave the inner
			// stream's rejection unobserved.
			void inner.result().catch(() => {});

			for await (const event of inner) stream.push(event);

			stream.end(await inner.result());
		} catch (error) {
			const abort = signal?.aborted === true || is_abort_error(error);

			const message = failure_reply(
				model,
				abort ? aborted_text : error_text(error),
				{ abort },
			);

			if (error instanceof MissingProviderSdk)
				message.missing_sdk = error.sdk;

			stream.push({
				type: 'error',
				reason: abort ? 'aborted' : 'error',
				error: message,
			});
			stream.end(message);
		}
	})();

	return stream;
}

/** Cleanup called when a session's resources are released. */
export type SessionResourceCleanup = (session_id?: string) => void;

const session_cleanups = new Set<SessionResourceCleanup>();

/**
 * Register a cleanup for session resources. Returns a function that removes it.
 * Sessions release resources by id; a cleanup that ignores the id is released
 * with any session.
 */
export function register_session_resource_cleanup(
	cleanup: SessionResourceCleanup,
): () => void {
	session_cleanups.add(cleanup);

	return () => {
		session_cleanups.delete(cleanup);
	};
}

/**
 * Release the resources held for `session_id`. Every cleanup runs even when an
 * earlier one throws; the failures are then reported together.
 */
export function cleanup_session_resources(session_id?: string): void {
	const failures: unknown[] = [];

	for (const cleanup of session_cleanups) {
		try {
			cleanup(session_id);
		} catch (error) {
			failures.push(error);
		}
	}

	if (failures.length)
		throw new AggregateError(
			failures,
			'Failed to cleanup session resources',
		);
}
