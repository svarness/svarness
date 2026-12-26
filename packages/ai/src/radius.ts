// pi-messages API (`pi-messages`), the protocol the Radius gateway speaks.
//
// The request is one POST of `{ model, context, options }` to
// `<baseUrl>/messages`. The reply is an SSE stream of serialized
// assistant-message events ending in `done` or `error`.

import * as v from 'valibot';

import { ArgumentStream } from './other-shared.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	JsonObject,
	JsonValue,
	Model,
	SimpleStreamOptions,
	ToolCall,
	Usage,
} from './types.ts';
import {
	is_boolean,
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	type WireObject,
} from './wire-values.ts';
import { post_json, reply_for, sse } from './wire.ts';

/** A JSON value reported by a terminal event, validated before use. */
const json_value_schema: v.GenericSchema<JsonValue> = v.lazy(() =>
	v.union([
		v.null(),
		v.boolean(),
		v.number(),
		v.string(),
		v.array(json_value_schema),
		json_object_schema,
	]),
);

const json_object_schema: v.GenericSchema<JsonObject> = v.lazy(() =>
	v.record(v.string(), json_value_schema),
);

/** The usage a terminal event reports; a malformed one keeps the default. */
const usage_schema: v.GenericSchema<Usage> = v.looseObject({
	input: v.number(),
	output: v.number(),
	cacheRead: v.number(),
	cacheWrite: v.number(),
	cacheWrite1h: v.optional(v.number()),
	reasoning: v.optional(v.number()),
	imageOutput: v.optional(v.number()),
	totalTokens: v.number(),
	cost: v.looseObject({
		input: v.number(),
		output: v.number(),
		cacheRead: v.number(),
		cacheWrite: v.number(),
		total: v.number(),
		totalFromProvider: v.optional(v.boolean()),
	}),
});

/** The text a delta event carries. The protocol sends strings. */
function delta_text<T>(value: T): string {
	if (is_string(value)) return value;

	if (is_number(value) || is_boolean(value)) return String(value);

	return '';
}

function messages_url(base_url: string): string {
	return `${base_url.replace(/\/+$/u, '')}/messages`;
}

/** Backend default applies unless the caller opts in to long retention. */
function cache_retention(
	options: SimpleStreamOptions,
): string | undefined {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	return options.env?.PI_CACHE_RETENTION === 'long'
		? 'long'
		: undefined;
}

/**
 * One pi-messages reply. The adapter converts the backend's serialized events
 * into harness events and returns the terminal message; the stream wrapper owns
 * `start`, `done` and `error`.
 */
export async function radius(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	const api_key = options.apiKey;

	if (!api_key)
		throw new Error(
			`No API key provided for provider "${model.provider}"`,
		);

	const payload = {
		model: model.id,
		context,
		options: {
			temperature: options.temperature,
			maxTokens: options.maxTokens,
			reasoning: options.reasoning,
			cacheRetention: cache_retention(options),
			sessionId: options.sessionId,
			toolChoice: options.toolChoice,
		},
	};

	const response = await post_json(
		messages_url(model.baseUrl),
		payload,
		{
			authorization: `Bearer ${api_key}`,
			accept: 'text/event-stream',
		},
		model,
		options,
	);

	const reply = reply_for(model);
	reply.stopReason = 'pending';

	const arguments_by_index = new Map<number, ArgumentStream>();

	for await (const { data } of sse(response, options.signal)) {
		const raw = data.trim();

		if (raw === '' || raw === '[DONE]') continue;

		let parsed: unknown;

		try {
			parsed = JSON.parse(raw);
		} catch {
			throw new Error(
				`Malformed pi-messages stream event: ${raw.slice(0, 200)}`,
			);
		}

		if (!is_object(parsed))
			throw new Error('Invalid pi-messages stream event');

		const event = parsed;
		const type = event.type;

		if (!is_string(type))
			throw new Error('pi-messages event has no type');

		if (type === 'done' || type === 'error') {
			apply_terminal(reply, event);

			if (type === 'done') return reply;

			const message =
				text_of(event.errorMessage) ??
				'The provider reported an error';

			const error = new Error(message);

			if (event.reason === 'aborted') error.name = 'AbortError';
			throw error;
		}

		if (type === 'start') continue;

		const index = content_index(reply, event, type);

		switch (type) {
			case 'text_start':
				reply.content[index] = { type: 'text', text: '' };
				emit({
					type: 'text_start',
					contentIndex: index,
					partial: reply,
				});
				break;
			case 'text_delta': {
				const delta = delta_text(event.delta);
				text_block(reply, index).text += delta;
				emit({
					type: 'text_delta',
					contentIndex: index,
					delta,
					partial: reply,
				});
				break;
			}

			case 'text_end': {
				const block = text_block(reply, index);
				block.text = is_string(event.content)
					? event.content
					: block.text;

				if (is_string(event.contentSignature))
					block.textSignature = event.contentSignature;
				emit({
					type: 'text_end',
					contentIndex: index,
					content: block.text,
					partial: reply,
				});
				break;
			}

			case 'thinking_start':
				reply.content[index] = { type: 'thinking', thinking: '' };
				emit({
					type: 'thinking_start',
					contentIndex: index,
					partial: reply,
				});
				break;
			case 'thinking_delta': {
				const delta = delta_text(event.delta);
				thinking_block(reply, index).thinking += delta;
				emit({
					type: 'thinking_delta',
					contentIndex: index,
					delta,
					partial: reply,
				});
				break;
			}

			case 'thinking_end': {
				const block = thinking_block(reply, index);
				block.thinking = is_string(event.content)
					? event.content
					: block.thinking;

				if (is_string(event.contentSignature))
					block.thinkingSignature = event.contentSignature;

				if (is_boolean(event.redacted))
					block.redacted = event.redacted;
				emit({
					type: 'thinking_end',
					contentIndex: index,
					content: block.thinking,
					partial: reply,
				});
				break;
			}

			case 'toolcall_start': {
				const call: ToolCall = {
					type: 'toolCall',
					id: text_of(event.id) ?? '',
					name: text_of(event.toolName) ?? '',
					arguments: {},
				};

				reply.content[index] = call;
				arguments_by_index.set(index, new ArgumentStream());
				emit({
					type: 'toolcall_start',
					contentIndex: index,
					partial: reply,
				});
				break;
			}

			case 'toolcall_delta': {
				const accumulator = arguments_by_index.get(index);

				if (accumulator === undefined) break;
				const block = tool_call(reply, index);
				const delta = delta_text(event.delta);
				block.arguments = accumulator.append(delta);
				emit({
					type: 'toolcall_delta',
					contentIndex: index,
					delta,
					partial: reply,
				});
				break;
			}

			case 'toolcall_end': {
				const accumulator = arguments_by_index.get(index);
				arguments_by_index.delete(index);
				const block = tool_call(reply, index);
				const wire_call = event.toolCall;

				const terminal_arguments = is_object(wire_call)
					? v.safeParse(json_object_schema, wire_call.arguments)
					: undefined;

				if (is_object(wire_call)) {
					if (is_string(wire_call.id)) block.id = wire_call.id;

					if (is_string(wire_call.name)) block.name = wire_call.name;
				}

				if (terminal_arguments?.success) {
					block.arguments = terminal_arguments.output;
				} else if (accumulator !== undefined) {
					const parsed_arguments = accumulator.finish();
					block.arguments = parsed_arguments.arguments;

					if (parsed_arguments.arguments_error !== undefined)
						block.argumentsError = parsed_arguments.arguments_error;
				}

				emit({
					type: 'toolcall_end',
					contentIndex: index,
					toolCall: block,
					partial: reply,
				});
				break;
			}

			default:
				break;
		}
	}

	throw new Error(
		`${model.provider} stream ended without a terminal event`,
	);
}

/**
 * The content index comes from the wire and keys `content`. A start appends the
 * next block; every other event needs an existing one.
 */
function content_index(
	reply: AssistantMessage,
	event: WireObject,
	type: string,
): number {
	const raw = event.contentIndex;
	const index = number_of(raw);

	const limit = type.endsWith('_start')
		? reply.content.length
		: reply.content.length - 1;

	if (
		index === undefined ||
		!Number.isInteger(index) ||
		index < 0 ||
		index > limit
	) {
		throw new Error(
			`Invalid contentIndex ${JSON.stringify(raw)} in pi-messages ${type} event`,
		);
	}

	return index;
}

function text_block(reply: AssistantMessage, index: number) {
	const block = reply.content[index];

	if (block?.type !== 'text')
		throw new Error(
			`pi-messages event at index ${index} is not a text block`,
		);

	return block;
}

function thinking_block(reply: AssistantMessage, index: number) {
	const block = reply.content[index];

	if (block?.type !== 'thinking')
		throw new Error(
			`pi-messages event at index ${index} is not a thinking block`,
		);

	return block;
}

function tool_call(reply: AssistantMessage, index: number) {
	const block = reply.content[index];

	if (block?.type !== 'toolCall')
		throw new Error(
			`pi-messages event at index ${index} is not a tool call`,
		);

	return block;
}

function apply_terminal(
	reply: AssistantMessage,
	event: WireObject,
): void {
	const usage = v.safeParse(usage_schema, event.usage);

	if (usage.success) reply.usage = usage.output;

	if (is_string(event.responseId))
		reply.responseId = event.responseId;

	if (is_string(event.responseModel))
		reply.responseModel = event.responseModel;

	if (is_string(event.providerThinkingLevel))
		reply.providerThinkingLevel = event.providerThinkingLevel;

	if (event.type === 'done') {
		const reason = event.reason;

		if (
			reason === 'stop' ||
			reason === 'length' ||
			reason === 'toolUse'
		)
			reply.stopReason = reason;
		else reply.stopReason = 'error';

		return;
	}

	reply.stopReason = event.reason === 'aborted' ? 'aborted' : 'error';

	if (is_string(event.errorMessage))
		reply.errorMessage = event.errorMessage;
}
