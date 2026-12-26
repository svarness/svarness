// Mistral Conversations API (`mistral-conversations`).
//
// One POST to `<baseUrl>/v1/chat/completions` with `stream: true`; the reply is
// Mistral's SSE chunk stream. Chat-completion payloads use camelCase source
// fields here and are remapped to the snake_case wire fields before sending.

import { createHash } from 'node:crypto';
import {
	clamp_thinking_level,
	normalize_context,
} from './helpers.ts';
import {
	ArgumentStream,
	current_tools,
	prepare_transcript,
	sanitize_surrogates,
	system_text,
	system_update_text,
} from './other-shared.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	ImageContent,
	Model,
	SimpleStreamOptions,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from './types.ts';
import {
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	type WireObject,
} from './wire-values.ts';
import { post_json, reply_for, set_usage, sse } from './wire.ts';

/** Mistral requires tool call ids to be exactly this long, alphanumeric only. */
const TOOL_CALL_ID_LENGTH = 9;

/** A wire list member; the elements stay unparsed until each is read. */
function is_list(value: unknown): value is unknown[] {
	return Array.isArray(value);
}

/** Deterministic 9-character ids; Mistral rejects anything else. */
function tool_call_id_factory(): (id: string) => string {
	const forward = new Map<string, string>();
	const owner = new Map<string, string>();

	return (id) => {
		const known = forward.get(id);

		if (known !== undefined) return known;

		for (let attempt = 0; ; attempt += 1) {
			const candidate = derive_id(id, attempt);
			const current = owner.get(candidate);

			if (current === undefined || current === id) {
				forward.set(id, candidate);
				owner.set(candidate, id);

				return candidate;
			}
		}
	};
}

function derive_id(id: string, attempt: number): string {
	const normalized = id.replace(/[^a-zA-Z0-9]/g, '');

	if (attempt === 0 && normalized.length === TOOL_CALL_ID_LENGTH)
		return normalized;

	const base = normalized === '' ? id : normalized;
	const seed = attempt === 0 ? base : `${base}:${attempt}`;

	return createHash('sha256')
		.update(seed)
		.digest('hex')
		.slice(0, TOOL_CALL_ID_LENGTH);
}

function chat_url(base_url: string): string {
	const url = new URL(base_url);
	url.pathname = `${url.pathname.replace(/\/+$/u, '')}/v1/chat/completions`;

	return url.toString();
}

function has_header(
	headers: Record<string, string | null> | undefined,
	name: string,
): boolean {
	return (
		headers !== undefined &&
		Object.keys(headers).some((key) => key.toLowerCase() === name)
	);
}

/** The session id prompt caching reuses, when the caller allows caching. */
function cache_session_id(
	options: SimpleStreamOptions,
): string | undefined {
	if (options.cacheRetention === 'none') return undefined;

	return options.sessionId;
}

function strict_tool(
	tool: Tool,
	supports_strict: boolean,
): boolean | undefined {
	const setting = tool.constrainedSampling;

	if (setting === false) return false;

	if (setting?.type === 'json_schema' && supports_strict) return true;

	return undefined;
}

function to_function_tools(
	tools: Tool[],
	supports_strict: boolean,
): WireObject[] {
	return tools.map((tool) => ({
		type: 'function',
		function: {
			name: tool.name,
			description: tool.description,
			parameters: tool.parameters,
			strict: strict_tool(tool, supports_strict) ?? false,
		},
	}));
}

function image_part(image: ImageContent) {
	return {
		type: 'image_url',
		imageUrl: `data:${image.mimeType};base64,${image.data}`,
	};
}

function tool_result_text(
	text: string,
	has_images: boolean,
	supports_images: boolean,
	is_error: boolean,
): string {
	const trimmed = text.trim();
	const prefix = is_error ? '[tool error] ' : '';

	if (trimmed.length > 0) {
		const suffix =
			has_images && !supports_images
				? '\n[tool image omitted: model does not support images]'
				: '';

		return `${prefix}${trimmed}${suffix}`;
	}

	if (has_images) {
		if (supports_images)
			return is_error
				? '[tool error] (see attached image)'
				: '(see attached image)';

		return is_error
			? '[tool error] (image omitted: model does not support images)'
			: '(image omitted: model does not support images)';
	}

	return is_error
		? '[tool error] (no tool output)'
		: '(no tool output)';
}

function user_content(
	message: UserMessage,
	supports_images: boolean,
): WireObject | undefined {
	if (is_string(message.content)) {
		return {
			role: 'user',
			content: sanitize_surrogates(message.content),
		};
	}

	const had_images = message.content.some(
		(part) => part.type === 'image',
	);

	const content = message.content
		.filter((part) => part.type === 'text' || supports_images)
		.map((part) =>
			part.type === 'text'
				? { type: 'text', text: sanitize_surrogates(part.text) }
				: image_part(part),
		);

	if (content.length > 0) return { role: 'user', content };

	if (had_images && !supports_images)
		return {
			role: 'user',
			content: '(image omitted: model does not support images)',
		};

	return undefined;
}

function tool_message(
	message: ToolResultMessage,
	supports_images: boolean,
): WireObject {
	const text = message.content
		.filter((part): part is TextContent => part.type === 'text')
		.map((part) => sanitize_surrogates(part.text))
		.join('\n');

	const has_images = message.content.some(
		(part) => part.type === 'image',
	);

	const content: WireObject[] = [
		{
			type: 'text',
			text: tool_result_text(
				text,
				has_images,
				supports_images,
				message.isError,
			),
		},
	];

	if (supports_images) {
		for (const part of message.content) {
			if (part.type === 'image') content.push(image_part(part));
		}
	}

	return {
		role: 'tool',
		toolCallId: message.toolCallId,
		name: message.toolName,
		content,
	};
}

/** One assistant turn: its text and thinking parts, plus any tool calls. */
function assistant_message(
	message: AssistantMessage,
): WireObject | undefined {
	const parts: WireObject[] = [];
	const calls: WireObject[] = [];

	for (const block of message.content) {
		if (block.type === 'text') {
			if (block.text.trim().length > 0)
				parts.push({
					type: 'text',
					text: sanitize_surrogates(block.text),
				});
			continue;
		}

		if (block.type === 'thinking') {
			if (block.thinking.trim().length > 0) {
				parts.push({
					type: 'thinking',
					thinking: [
						{
							type: 'text',
							text: sanitize_surrogates(block.thinking),
						},
					],
				});
			}

			continue;
		}

		calls.push({
			id: block.id,
			type: 'function',
			function: {
				name: block.name,
				arguments: JSON.stringify(block.arguments ?? {}),
			},
			index: 0,
		});
	}

	if (parts.length === 0 && calls.length === 0) return undefined;

	const assistant: WireObject = {
		role: 'assistant',
		prefix: false,
	};

	if (parts.length > 0) assistant.content = parts;

	if (calls.length > 0) assistant.toolCalls = calls;

	return assistant;
}

function to_chat_messages(
	messages: Context['messages'],
	supports_images: boolean,
): WireObject[] {
	const result: WireObject[] = [];

	for (const [index, message] of messages.entries()) {
		if (message.role === 'system') {
			const text =
				index === 0
					? system_text(message)
					: system_update_text(message);

			if (text.length > 0)
				result.push({
					role: 'system',
					content: sanitize_surrogates(text),
				});
			continue;
		}

		if (message.role === 'user') {
			const converted = user_content(message, supports_images);

			if (converted !== undefined) result.push(converted);
			continue;
		}

		if (message.role === 'assistant') {
			const assistant = assistant_message(message);

			if (assistant !== undefined) result.push(assistant);
			continue;
		}

		result.push(tool_message(message, supports_images));
	}

	return result;
}

/** Mistral field names are snake_case on the wire. */
function to_wire_payload(payload: WireObject): WireObject {
	const wire: WireObject = { ...payload };

	for (const [source, target] of [
		['topP', 'top_p'],
		['maxTokens', 'max_tokens'],
		['randomSeed', 'random_seed'],
		['responseFormat', 'response_format'],
		['toolChoice', 'tool_choice'],
		['presencePenalty', 'presence_penalty'],
		['frequencyPenalty', 'frequency_penalty'],
		['parallelToolCalls', 'parallel_tool_calls'],
		['reasoningEffort', 'reasoning_effort'],
		['promptMode', 'prompt_mode'],
		['promptCacheKey', 'prompt_cache_key'],
		['safePrompt', 'safe_prompt'],
	] as const) {
		if (source in wire) {
			wire[target] = wire[source];
			delete wire[source];
		}
	}

	// SAFETY: build_payload always sets messages to an array of message objects.
	wire.messages = (payload.messages as WireObject[]).map(
		(message) => {
			const mapped: WireObject = { ...message };

			if ('toolCalls' in mapped) {
				mapped.tool_calls = mapped.toolCalls;
				delete mapped.toolCalls;
			}

			if ('toolCallId' in mapped) {
				mapped.tool_call_id = mapped.toolCallId;
				delete mapped.toolCallId;
			}

			if (Array.isArray(mapped.content)) {
				// SAFETY: a converted content list holds content-part objects only.
				mapped.content = (mapped.content as WireObject[]).map(
					(chunk) => {
						const wire_chunk: WireObject = { ...chunk };

						if ('imageUrl' in wire_chunk) {
							wire_chunk.image_url = wire_chunk.imageUrl;
							delete wire_chunk.imageUrl;
						}

						return wire_chunk;
					},
				);
			}

			return mapped;
		},
	);

	const format = wire.response_format;

	if (is_object(format)) {
		const wire_format: WireObject = { ...format };

		if ('jsonSchema' in wire_format) {
			wire_format.json_schema = wire_format.jsonSchema;
			delete wire_format.jsonSchema;
		}

		if (
			is_object(wire_format.json_schema) &&
			'schemaDefinition' in wire_format.json_schema
		) {
			const schema: WireObject = { ...wire_format.json_schema };
			schema.schema = schema.schemaDefinition;
			delete schema.schemaDefinition;
			wire_format.json_schema = schema;
		}

		wire.response_format = wire_format;
	}

	return wire;
}

/** How a provider finish reason maps onto the harness stop reason. */
interface StopMapping {
	readonly stop?: 'stop' | 'length' | 'toolUse';
	readonly error?: string;
}

function map_stop_reason(reason: string | null): StopMapping {
	if (reason === null) return { stop: 'stop' };

	switch (reason) {
		case 'stop':
			return { stop: 'stop' };
		case 'length':
		case 'model_length':
			return { stop: 'length' };
		case 'tool_calls':
			return { stop: 'toolUse' };
		default:
			return { error: `Provider stopped with: ${reason}` };
	}
}

function cached_prompt_tokens(
	usage: WireObject,
	prompt_tokens: number,
): number {
	const details =
		usage.promptTokensDetails ?? usage.prompt_tokens_details;

	const detail_tokens = is_object(details)
		? (details.cachedTokens ?? details.cached_tokens)
		: undefined;

	const raw =
		detail_tokens ??
		usage.numCachedTokens ??
		usage.num_cached_tokens ??
		0;

	const cached = is_number(raw) ? raw : 0;

	return Math.min(prompt_tokens, Math.max(0, cached));
}

function reasoning_options(
	model: Model,
	options: SimpleStreamOptions,
): WireObject {
	const clamped = options.reasoning
		? clamp_thinking_level(model, options.reasoning)
		: undefined;

	const reasoning = clamped === 'off' ? undefined : clamped;

	const effort_map = model.reasoning
		? model.thinkingLevelMap
		: undefined;

	const result: WireObject = {};

	if (effort_map) {
		result.reasoningEffort =
			reasoning !== undefined
				? (effort_map[reasoning] ?? 'high')
				: (effort_map.off ?? undefined);
	} else if (model.reasoning && reasoning !== undefined) {
		result.promptMode = 'reasoning';
	}

	return result;
}

function build_payload(
	model: Model,
	messages: Context['messages'],
	options: SimpleStreamOptions,
): WireObject {
	const payload: WireObject = {
		model: model.id,
		stream: true,
		messages: to_chat_messages(
			messages,
			model.input.includes('image'),
		),
	};

	const tools = current_tools(messages);

	if (tools.length > 0) {
		payload.tools = to_function_tools(
			tools,
			model.compat?.supportsStrictMode === true,
		);
	}

	if (options.temperature !== undefined)
		payload.temperature = options.temperature;
	// streamSimple defaults the reply cap to the model cap, as the API expects one.
	payload.maxTokens = options.maxTokens ?? model.maxTokens;

	if (options.toolChoice !== undefined)
		payload.toolChoice = options.toolChoice;

	Object.assign(payload, reasoning_options(model, options));

	const cache_key = cache_session_id(options);

	if (cache_key !== undefined) payload.promptCacheKey = cache_key;

	return payload;
}

function request_headers(
	model: Model,
	api_key: string,
	options: SimpleStreamOptions,
) {
	const headers = {
		accept: 'text/event-stream',
		authorization: `Bearer ${api_key}`,
	};

	const cache_key = cache_session_id(options);

	if (
		cache_key !== undefined &&
		!has_header(model.headers, 'x-affinity') &&
		!has_header(options.headers, 'x-affinity')
	)
		return { ...headers, 'x-affinity': cache_key };

	return headers;
}

/** The text or thinking block currently receiving streamed fragments. */
interface BlockCursor {
	value: TextContent | ThinkingContent | null;
}

function apply_chunk(
	reply: AssistantMessage,
	chunk: WireObject,
	emit: Emit,
	current: BlockCursor,
): void {
	const [first] = is_list(chunk.choices) ? chunk.choices : [];

	if (!is_object(first)) return;

	const choice = first;

	if (is_string(choice.finish_reason)) {
		reply.rawStopReason = choice.finish_reason;
		const mapped = map_stop_reason(choice.finish_reason);

		if (mapped.stop) reply.stopReason = mapped.stop;

		if (mapped.error) reply.errorMessage = mapped.error;
	}

	const delta = choice.delta;

	if (!is_object(delta)) return;

	const emit_text = (fragment: string) => {
		const text = sanitize_surrogates(fragment);

		if (text === '') return;

		if (current.value === null || current.value.type !== 'text') {
			finish_block(current, reply, emit);
			current.value = { type: 'text', text: '' };
			reply.content.push(current.value);
			emit({
				type: 'text_start',
				contentIndex: reply.content.length - 1,
				partial: reply,
			});
		}

		current.value.text += text;
		emit({
			type: 'text_delta',
			contentIndex: reply.content.length - 1,
			delta: text,
			partial: reply,
		});
	};

	const emit_thinking = (fragment: string) => {
		const thinking = sanitize_surrogates(fragment);

		if (thinking === '') return;

		if (current.value === null || current.value.type !== 'thinking') {
			finish_block(current, reply, emit);
			current.value = { type: 'thinking', thinking: '' };
			reply.content.push(current.value);
			emit({
				type: 'thinking_start',
				contentIndex: reply.content.length - 1,
				partial: reply,
			});
		}

		current.value.thinking += thinking;
		emit({
			type: 'thinking_delta',
			contentIndex: reply.content.length - 1,
			delta: thinking,
			partial: reply,
		});
	};

	const content = delta.content;

	if (is_string(content)) {
		emit_text(content);

		return;
	}

	const items = is_list(content) ? content : [];

	for (const item of items) {
		if (is_string(item)) {
			emit_text(item);
			continue;
		}

		if (!is_object(item)) continue;

		if (item.type === 'thinking') {
			const parts = is_list(item.thinking) ? item.thinking : [];

			emit_thinking(
				parts
					.map((part) =>
						is_object(part) && is_string(part.text) ? part.text : '',
					)
					.filter((text) => text.length > 0)
					.join(''),
			);
			continue;
		}

		if (item.type === 'text' && is_string(item.text))
			emit_text(item.text);
	}
}

function finish_block(
	current: BlockCursor,
	reply: AssistantMessage,
	emit: Emit,
): void {
	const block = current.value;
	current.value = null;

	if (block === null) return;

	const index = reply.content.indexOf(block);

	if (index < 0) return;

	if (block.type === 'text') {
		emit({
			type: 'text_end',
			contentIndex: index,
			content: block.text,
			partial: reply,
		});
	} else {
		emit({
			type: 'thinking_end',
			contentIndex: index,
			content: block.thinking,
			partial: reply,
		});
	}
}

interface OpenCall {
	content_index: number;
	arguments: ArgumentStream;
}

function apply_tool_calls(
	reply: AssistantMessage,
	delta: WireObject,
	open_calls: Map<string | number, OpenCall>,
	emit: Emit,
	current: BlockCursor,
): void {
	const calls = is_list(delta.tool_calls) ? delta.tool_calls : [];

	for (const raw of calls) {
		if (!is_object(raw)) continue;

		finish_block(current, reply, emit);

		const fn = is_object(raw.function) ? raw.function : undefined;
		const index = number_of(raw.index);
		const given_id = text_of(raw.id);

		const id =
			given_id !== undefined && given_id !== 'null'
				? given_id
				: derive_id(`toolcall:${index ?? 0}`, 0);

		const key = index ?? id;
		const name = text_of(fn?.name) ?? '';

		let open = open_calls.get(key);

		if (open === undefined) {
			const call: ToolCall = {
				type: 'toolCall',
				id,
				name,
				arguments: {},
			};

			reply.content.push(call);
			open = {
				content_index: reply.content.length - 1,
				arguments: new ArgumentStream(),
			};
			open_calls.set(key, open);
			emit({
				type: 'toolcall_start',
				contentIndex: open.content_index,
				partial: reply,
			});
		}

		const raw_arguments = fn?.arguments;

		const fragment = is_string(raw_arguments)
			? raw_arguments
			: JSON.stringify(raw_arguments ?? {});

		const block = reply.content[open.content_index];

		if (block.type === 'toolCall')
			block.arguments = open.arguments.append(fragment);

		emit({
			type: 'toolcall_delta',
			contentIndex: open.content_index,
			delta: fragment,
			partial: reply,
		});
	}
}

function finish_calls(
	reply: AssistantMessage,
	open_calls: Map<string | number, OpenCall>,
	emit: Emit,
): void {
	for (const open of open_calls.values()) {
		const block = reply.content[open.content_index];

		if (block.type !== 'toolCall') continue;

		const parsed = open.arguments.finish();
		block.arguments = parsed.arguments;

		if (parsed.arguments_error !== undefined)
			block.argumentsError = parsed.arguments_error;

		emit({
			type: 'toolcall_end',
			contentIndex: open.content_index,
			toolCall: block,
			partial: reply,
		});
	}

	open_calls.clear();
}

/**
 * One Mistral Conversations reply. The adapter reports content only; the stream
 * wrapper owns `start`, `done` and `error`.
 */
export async function mistral(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	const api_key = options.apiKey;

	if (!api_key)
		throw new Error(`No API key for provider: ${model.provider}`);

	const normalize_id = tool_call_id_factory();
	const normalized = normalize_context(context);

	const transcript = prepare_transcript(
		normalized.messages,
		model,
		normalize_id,
	);

	let payload = build_payload(model, transcript, options);

	// The hook sees the chat payload, before the snake_case wire conversion.
	const next_payload = await options.onPayload?.(payload, model);

	if (next_payload !== undefined) payload = next_payload;

	const response = await post_json(
		chat_url(model.baseUrl),
		to_wire_payload(payload),
		request_headers(model, api_key, options),
		model,
		{ ...options, onPayload: undefined },
	);

	const reply = reply_for(model);
	reply.stopReason = 'pending';

	const current: BlockCursor = {
		value: null,
	};

	const open_calls = new Map<string | number, OpenCall>();

	for await (const { data } of sse(response, options.signal)) {
		const raw = data.trim();

		if (raw === '') continue;

		if (raw === '[DONE]') break;

		let chunk: unknown;

		try {
			chunk = JSON.parse(raw);
		} catch {
			throw new Error(
				`Malformed Mistral stream event: ${raw.slice(0, 200)}`,
			);
		}

		if (!is_object(chunk))
			throw new Error('Invalid Mistral streaming event');

		const response_id = text_of(chunk.id);

		if (reply.responseId === undefined && response_id !== undefined)
			reply.responseId = response_id;

		const usage = chunk.usage;

		if (is_object(usage)) {
			const prompt = number_of(usage.prompt_tokens) ?? 0;

			const cached = cached_prompt_tokens(usage, prompt);
			set_usage(reply, model, {
				input: Math.max(0, prompt - cached),
				output: number_of(usage.completion_tokens) ?? 0,
				cacheRead: cached,
				cacheWrite: 0,
			});

			const total = number_of(usage.total_tokens);

			if (total !== undefined) reply.usage.totalTokens = total;
		}

		apply_chunk(reply, chunk, emit, current);

		const [first_choice] = is_list(chunk.choices)
			? chunk.choices
			: [];

		if (is_object(first_choice)) {
			const delta = first_choice.delta;

			if (is_object(delta))
				apply_tool_calls(reply, delta, open_calls, emit, current);
		}
	}

	finish_block(current, reply, emit);
	finish_calls(reply, open_calls, emit);

	if (options.signal?.aborted) throw new Error('Request was aborted');

	if (reply.stopReason === 'pending')
		throw new Error('Mistral stream ended without a finish reason');

	if (reply.stopReason === 'error' || reply.stopReason === 'aborted')
		throw new Error(
			reply.errorMessage ?? 'An unknown error occurred',
		);

	return reply;
}
