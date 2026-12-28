import {
	is_context_overflow,
	is_recoverable_length,
	MissingProviderSdk,
	provider_failure,
	type AssistantMessage,
	type AssistantMessageEvent,
	type Context,
	type ImageContent,
	type Message,
	type ProviderErrorKind,
	type TextContent,
	type ToolCall,
} from '@svarness/ai';
import { restore_image_chips } from '@svarness/core';
import type {
	ChatModel,
	ImageAttachment,
	RequestMessage,
	SteerMessage,
	TurnAttachment,
	WorkspaceTools,
} from '@svarness/domain';
import type { AgentContext } from './context/agent/context.ts';
import { create_context_view } from './context/breakdown.ts';
import { without_images } from './images/index.ts';
import { reply_prompt_parts, system_prompt } from './prompt/index.ts';
import {
	failed_request,
	finished_request,
	finished_tool,
} from './request/events.ts';
import { content_tokens } from './token-estimates.ts';
import { tool_messages, type RoundMessage } from './tool-rounds.ts';
import { offered_tools, run_call } from './tools/dispatch.ts';
import { bundled_docs_dir } from './tools/docs.ts';

const guidance: Record<ProviderErrorKind, string> = {
	authentication: 'Check your API key or sign in again with /login.',
	billing:
		'Check your spending limit, available credit or unpaid invoices.',
	rate_limit: 'Rate limit reached. Wait a moment and try again.',
	access: 'Check that your account has access to this model.',
	model_unavailable:
		'This model is unavailable. Choose another with /model.',
	context_overflow:
		"The conversation no longer fits the model's context window. Use /compact, or choose a model with a larger window.",
	service_unavailable:
		'The service is temporarily unavailable. Try again shortly.',
};

class ProviderRequestError extends Error {}

export class ContextOverflowError extends ProviderRequestError {
	constructor(prefix = '') {
		super(prefix + guidance.context_overflow);
	}
}

export async function consume_stream(
	events: AsyncIterable<AssistantMessageEvent>,
	signal: AbortSignal,
	on_text?: (delta: string) => void,
	on_thinking?: (delta: string) => void,
	on_thinking_end?: () => void,
) {
	for await (const event of events) {
		signal.throwIfAborted();

		if (event.type === 'text_delta') on_text?.(event.delta);

		if (event.type === 'thinking_delta') on_thinking?.(event.delta);

		if (event.type === 'thinking_end') on_thinking_end?.();

		if (event.type === 'done') return event.message;

		if (event.type === 'error') {
			if (event.error.missing_sdk)
				throw new ConfigurationError(
					new MissingProviderSdk(event.error.missing_sdk).message,
				);

			const failure = provider_failure(event.error);

			if (failure) {
				const { provider, kind, status } = failure;
				const http = status ? ` (HTTP ${status})` : '';
				const prefix = `${provider ?? 'Model provider'}${http}: `;

				if (kind === 'context_overflow')
					throw new ContextOverflowError(prefix);

				throw new ProviderRequestError(
					prefix + (kind ? guidance[kind] : 'Model request failed.'),
				);
			}

			break;
		}
	}

	throw new Error('Incomplete provider stream.');
}

const empty_usage: AssistantMessage['usage'] = {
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

export type ContextFor = (
	model: Pick<AssistantMessage, 'api' | 'provider'> & { id: string },
) => Context;

export type ModelReply = AssistantMessage & {
	context_window?: number;
	max_output?: number;
};

export type Request = (
	context: ContextFor,
	signal: AbortSignal,
	on_text?: (delta: string) => void,
	on_thinking?: (delta: string) => void,
	attachment?: TurnAttachment,
	on_thinking_end?: () => void,
) => Promise<ModelReply>;

export class ConfigurationError extends Error {}

export function user_content(
	text: string,
	images: readonly ImageAttachment[],
): (TextContent | ImageContent)[] {
	const restored = restore_image_chips(text, images);

	return [
		{ type: 'text', text: restored.text },
		...restored.images.map((image): ImageContent => ({
			type: 'image',
			data: image.data,
			mimeType: image.mime,
		})),
	];
}

const steering_message = (m: SteerMessage): Message => ({
	role: 'user',
	content: user_content(m.text, m.images ?? []),
	timestamp: Date.now(),
});

export function replay_message(
	message: RequestMessage,
	{ api, provider, id }: Parameters<ContextFor>[0],
): Message[] {
	const { role, text, images } = message;
	const timestamp = Date.now();

	if (role === 'user') {
		const content = images?.length
			? user_content(text, images)
			: text;

		const part = message.attachment?.part;
		const attachment = part && (() => part);

		return [{ role, content, timestamp, attachment }];
	}

	const messages: Message[] = [...tool_messages(message)];

	if (text || !messages.length)
		messages.push({
			role,
			content: [{ type: 'text', text }],
			api,
			provider,
			model: id,
			usage: empty_usage,
			stopReason: 'stop',
			timestamp,
		});

	return messages;
}

export const replay = (
	messages: readonly RequestMessage[],
	model: Parameters<ContextFor>[0],
) => messages.flatMap((message) => replay_message(message, model));

function paragraphs(write: (delta: string) => void) {
	let previous = false,
		wrote = false;

	return {
		write: (delta: string) => {
			if (!delta) return;

			if (previous && !wrote) write('\n\n');
			wrote = true;
			write(delta);
		},
		next: () => {
			previous ||= wrote;
			wrote = false;
		},
		retry() {
			wrote = false;
		},
	};
}

function check_calls(calls: readonly ToolCall[], ids: Set<string>) {
	for (const { id } of calls) {
		if (typeof id !== 'string' || !id.trim() || ids.has(id))
			throw new Error('Invalid or duplicate tool call ID.');
		ids.add(id);
	}
}

function image_checked(
	context: ContextFor,
	block: boolean,
): ContextFor {
	return (model) => {
		const built = block
			? without_images(context(model))
			: context(model);

		const input = (model as { input?: unknown }).input;
		const latest = built.messages.at(-1);

		// Adapters replace images in earlier turns with placeholders.
		if (
			Array.isArray(input) &&
			!input.includes('image') &&
			latest?.role === 'user' &&
			(latest.attachment?.().type === 'input_image' ||
				(Array.isArray(latest.content) &&
					latest.content.some((c) => c.type === 'image')))
		)
			throw new ConfigurationError(
				'This model does not accept images. Choose another model with /model or remove the image.',
			);

		return built;
	};
}

function transformed_text(
	transform: (delta: string, final: boolean) => string,
	write: (delta: string) => void,
) {
	let output = '';
	let changed = false;

	function emit(delta: string, final: boolean) {
		const next = transform(delta, final);
		changed ||= next !== delta;
		output += next;
		write(next);
	}

	return {
		write: (delta: string) => emit(delta, false),
		finish(reply: ModelReply) {
			emit('', true);

			if (!changed || reply.stopReason !== 'toolUse') return;

			// Tool rounds replay provider blocks rather than the visible text.
			// Keep tool calls and reasoning, not signatures for replaced text.
			const content: ModelReply['content'] = [];
			let original = '';
			let first: number | undefined;

			for (const part of reply.content) {
				if (part.type === 'text') {
					first ??= content.length;
					original += part.text;
				} else content.push(part);
			}

			if (output === original) return;

			if (output)
				content.splice(first ?? 0, 0, { type: 'text', text: output });
			reply.content = content;
		},
	};
}

function reply_streams(
	on_event: Parameters<ChatModel['reply']>[0]['on_event'],
) {
	return {
		text: paragraphs((delta) => on_event({ type: 'text', delta })),
		thinking: paragraphs((delta) =>
			on_event({ type: 'thinking', delta }),
		),
	};
}

export type ModelCapabilities = string | (() => string);

export function bind_model(
	transport: Request,
	tools?: WorkspaceTools,
	summary?: ModelCapabilities,
	docs?: string,
	agent?: () => AgentContext,
): ChatModel {
	const request: Request = async (context, signal, ...stream) => {
		signal.throwIfAborted();

		const checked = image_checked(context, !!tools?.images?.().block);

		try {
			const reply = await transport(checked, signal, ...stream);

			signal.throwIfAborted();

			return reply;
		} catch (error) {
			signal.throwIfAborted();

			if (
				error instanceof ConfigurationError ||
				error instanceof ProviderRequestError
			)
				throw error;
			throw new Error(
				'Model request failed. Check your connection, login or API key, model access and quota.',
			);
		}
	};

	const view = create_context_view();
	const bundled = summary && bundled_docs_dir();

	return {
		breakdown: view.breakdown,
		async reply(input) {
			const { signal, on_event } = input;
			let { messages } = input;
			const loaded = agent?.();
			const call_input = { ...input, agent: loaded };

			const capabilities =
				typeof summary === 'function' ? summary() : summary;

			const docs_dir = docs ?? (capabilities ? bundled : undefined);
			const offered = offered_tools(input, tools, docs_dir);

			const app = { tools: !!tools, capabilities, docs: !!docs_dir };
			const parts = reply_prompt_parts(input, app, loaded);

			const prompt = system_prompt(parts);
			input.on_prompt?.(prompt);
			view.record({ parts, tools: offered, agent: loaded });

			const hops: Message[] = [];
			const ids = new Set<string>();
			let base: Message[] | undefined;

			const attachment = messages.at(-1)?.attachment;

			const { text, thinking } = reply_streams(on_event);
			let recovering = false;

			async function compact(added?: number) {
				const shorter = await input.compact?.(added);

				signal.throwIfAborted();

				if (!shorter) return false;
				messages = shorter;
				base = undefined;
				hops.length = 0;

				return true;
			}

			// One summary per request that does not fit, then send it again.
			async function recovered(discard?: () => void) {
				if (recovering || !(await compact())) return false;
				recovering = true;
				discard?.();
				text.retry();
				thinking.retry();

				return true;
			}

			for (;;) {
				const started_at = Date.now();
				const discard = input.checkpoint?.();
				const transform = input.transform?.();

				const stream =
					transform && transformed_text(transform, text.write);

				let reply: ModelReply;

				try {
					reply = await request(
						(model) => ({
							systemPrompt: prompt,
							tools: offered.length ? offered : undefined,
							messages: [
								...(base ??= replay(messages, model)),
								...hops,
							],
						}),
						signal,
						stream?.write ?? text.write,
						thinking.write,
						attachment,
						() => on_event({ type: 'thinking_end' }),
					);
				} catch (error) {
					on_event(failed_request(started_at, signal.aborted));

					if (
						error instanceof ContextOverflowError &&
						(await recovered(discard))
					)
						continue;
					throw error;
				}

				// Some providers report a normal stop even when input overflowed.
				const overflow = is_context_overflow(
					reply,
					reply.context_window,
				)
					? new ContextOverflowError()
					: undefined;

				const record = finished_request(reply, started_at);

				if (overflow) record.error = overflow.message;
				else if (
					reply.stopReason === 'stop' ||
					reply.stopReason === 'toolUse'
				)
					stream?.finish(reply);
				on_event(record);

				if (
					overflow ||
					is_recoverable_length(reply, reply.max_output ?? 0)
				) {
					if (await recovered(discard)) continue;

					if (overflow) {
						discard?.();
						throw overflow;
					}
				}

				recovering = false;

				const calls = reply.content.filter(
					(block) => block.type === 'toolCall',
				);

				if (reply.stopReason === 'stop' && calls.length === 0) return;

				if (reply.stopReason === 'length')
					throw new Error(
						"The reply reached the model's output limit and was cut off.",
					);

				if (reply.stopReason !== 'toolUse' || !calls.length)
					throw new Error('Incomplete chat reply.');

				check_calls(calls, ids);

				const round: RoundMessage[] = [reply];

				for (const call of calls) {
					signal.throwIfAborted();
					const started_at = Date.now();

					const on_tool = (name: string) =>
						on_event({ type: 'tool_start', call_id: call.id, name });

					const { result, display, metrics, receipt } =
						await run_call(
							call,
							call_input,
							on_tool,
							tools,
							docs_dir,
						);

					on_event(
						finished_tool(call, started_at, result, display, metrics),
					);

					if (receipt) on_event(receipt);

					if (result.content.some((part) => part.type === 'image'))
						on_event({
							type: 'tool_images',
							tool: call.name,
							result: round.length,
							failed: result.isError,
						});
					round.push(result);
				}

				hops.push(...round);
				input.on_round?.(round);

				// Before steering: the cut must not fall after results the
				// model has not read.
				await compact(
					round.reduce(
						(sum, { content }) => sum + content_tokens(content),
						0,
					),
				);

				for (const m of input.steer?.() ?? [])
					hops.push(steering_message(m));
				text.next();
				thinking.next();
			}
		},
	};
}
