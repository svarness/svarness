// Shared request/stream support for bedrock-converse-stream,
// mistral-conversations and pi-messages.
//
// These helpers are protocol groundwork only: transcript preparation, system
// message text, live tool-argument parsing and Unicode sanitation. Each adapter
// keeps its own wire conversion.

import { content_text } from './helpers.ts';
import type {
	ImageContent,
	JsonObject,
	Message,
	SystemMessage,
	TextContent,
	Tool,
	ToolCall,
} from './types.ts';
import { parse_args } from './wire.ts';

/** The leading prompt text of one system message, sections included. */
export function system_text(message: SystemMessage): string {
	const parts = [content_text(message.content)];

	for (const text of Object.values(message.sections ?? {})) {
		if (text !== null) parts.push(text);
	}

	return parts.filter((part) => part.length > 0).join('\n\n');
}

/** A later system message rendered for APIs that accept them mid-conversation. */
export function system_update_text(message: SystemMessage): string {
	const parts: string[] = [];
	const text = content_text(message.content);

	if (text.length > 0) parts.push(text);

	for (const [name, value] of Object.entries(
		message.sections ?? {},
	)) {
		parts.push(
			value === null
				? `Removed system prompt section "${name}".`
				: `Updated system prompt section "${name}":\n\n${value}`,
		);
	}

	return parts.join('\n\n');
}

/** Prompt text of every system message, in order, for one-prompt APIs. */
export function collapsed_system_text(
	messages: readonly Message[],
): string | undefined {
	const parts: string[] = [];

	for (const message of messages) {
		if (message.role !== 'system') continue;

		const text = system_text(message);

		if (text.length > 0) parts.push(text);
	}

	return parts.length > 0 ? parts.join('\n\n') : undefined;
}

/**
 * Tools available at the end of the transcript. A leading system message carries
 * the request's tools as `toolsAdded`; later system messages add or remove.
 */
export function current_tools(messages: readonly Message[]): Tool[] {
	const tools = new Map<string, Tool>();

	for (const message of messages) {
		if (message.role !== 'system') continue;

		for (const tool of message.toolsAdded ?? [])
			tools.set(tool.name, tool);

		for (const reference of message.toolsRemoved ?? [])
			tools.delete(reference.name);
	}

	return [...tools.values()];
}

/** Whether a model can receive images. */
export function supports_images(model: {
	input: readonly string[];
}): boolean {
	return model.input.includes('image');
}

function replace_images_with_placeholder(
	content: (TextContent | ImageContent)[],
	placeholder: string,
): (TextContent | ImageContent)[] {
	const result: (TextContent | ImageContent)[] = [];
	let previous_was_placeholder = false;

	for (const block of content) {
		if (block.type === 'image') {
			if (!previous_was_placeholder)
				result.push({ type: 'text', text: placeholder });
			previous_was_placeholder = true;
			continue;
		}

		result.push(block);
		previous_was_placeholder = block.text === placeholder;
	}

	return result;
}

/** Replace images with a placeholder for a model that cannot receive them. */
export function downgrade_unsupported_images(
	messages: readonly Message[],
	model: { input: readonly string[] },
): Message[] {
	if (supports_images(model)) return messages.slice();

	return messages.map((message) => {
		if (message.role === 'user' && Array.isArray(message.content)) {
			return {
				...message,
				content: replace_images_with_placeholder(
					message.content,
					'(image omitted: model does not support images)',
				),
			};
		}

		if (message.role === 'toolResult') {
			return {
				...message,
				content: replace_images_with_placeholder(
					message.content,
					'(tool image omitted: model does not support images)',
				),
			};
		}

		return message;
	});
}

/**
 * Make a stored transcript safe to replay on `model`:
 *
 * - images are downgraded when the model has no image input;
 * - thinking from another model is dropped, since its signature is not valid here;
 * - tool call ids pass through `normalize_id` when the turn came from another model;
 * - a tool call with no stored result gets a synthetic error result, so the next
 *   request is well-formed;
 * - errored or aborted assistant turns are skipped, and a system message that
 *   lands between a tool call and its results is held until the results are in.
 */
export function prepare_transcript(
	messages: readonly Message[],
	model: {
		provider: string;
		api: string;
		id: string;
		input: readonly string[];
	},
	normalize_id?: (id: string) => string,
): Message[] {
	const normalized: Message[] = messages.map((message) =>
		message.content == null ? { ...message, content: [] } : message,
	);

	const image_aware = downgrade_unsupported_images(normalized, model);
	const id_map = new Map<string, string>();

	const transformed: Message[] = image_aware.map((message) => {
		if (message.role === 'system' || message.role === 'user')
			return message;

		if (message.role === 'toolResult') {
			const mapped = id_map.get(message.toolCallId);

			return mapped && mapped !== message.toolCallId
				? { ...message, toolCallId: mapped }
				: message;
		}

		if (message.role !== 'assistant') return message;

		const is_same_turn =
			message.provider === model.provider &&
			message.api === model.api &&
			message.model === model.id;

		const blocks: typeof message.content = [];

		for (const block of message.content) {
			if (block.type === 'thinking') {
				if (!is_same_turn) continue;

				if (
					block.redacted === true ||
					(block.thinkingSignature !== undefined &&
						block.thinkingSignature !== '')
				) {
					blocks.push(block);
					continue;
				}

				if (block.thinking.trim() === '') continue;
				blocks.push(block);
				continue;
			}

			if (block.type === 'toolCall') {
				const call: ToolCall = { ...block };

				if (!is_same_turn) delete call.thoughtSignature;

				if (!is_same_turn && normalize_id) {
					const normalized_id = normalize_id(block.id);

					if (normalized_id !== block.id) {
						id_map.set(block.id, normalized_id);
						call.id = normalized_id;
					}
				}

				blocks.push(call);
				continue;
			}

			if (block.type === 'text') {
				blocks.push(
					is_same_turn ? block : { type: 'text', text: block.text },
				);
				continue;
			}

			blocks.push(block);
		}

		return { ...message, content: blocks };
	});

	const result: Message[] = [];
	let pending: ToolCall[] = [];
	let answered = new Set<string>();
	const held_system: SystemMessage[] = [];

	const close_pending = () => {
		for (const call of pending) {
			if (answered.has(call.id)) continue;
			result.push({
				role: 'toolResult',
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: 'text', text: 'No result provided' }],
				isError: true,
				timestamp: Date.now(),
			});
		}

		pending = [];
		answered = new Set();
		result.push(...held_system);
		held_system.length = 0;
	};

	for (const message of transformed) {
		if (message.role === 'assistant') {
			close_pending();

			if (
				message.stopReason === 'error' ||
				message.stopReason === 'aborted'
			)
				continue;

			const calls = message.content.filter(
				(block): block is ToolCall => block.type === 'toolCall',
			);

			if (calls.length > 0) {
				pending = calls;
				answered = new Set();
			}

			result.push(message);
			continue;
		}

		if (message.role === 'toolResult') {
			answered.add(message.toolCallId);
			result.push(message);
			continue;
		}

		if (message.role === 'system') {
			if (pending.length > 0) held_system.push(message);
			else result.push(message);
			continue;
		}

		close_pending();
		result.push(message);
	}

	close_pending();

	return result;
}

/** The parsed tool-call arguments, plus the raw text when it did not parse. */
export interface FinishedArguments {
	arguments: JsonObject;
	arguments_error?: string;
}

/**
 * Live tool-call argument text. Deltas arrive as fragments of one JSON object;
 * `append` returns the object as far as it parses, for live display only, and
 * `finish` returns the final parse plus the text when it did not parse.
 */
export class ArgumentStream {
	#text = '';

	append(delta: string): JsonObject {
		this.#text += delta;

		return partial_arguments(this.#text) ?? {};
	}

	finish(): FinishedArguments {
		const text = this.#text;
		this.#text = '';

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
}

/** `text` as a JSON object, or undefined when it is not one. */
function parse_object(text: string): JsonObject | undefined {
	try {
		return parse_args(text);
	} catch {
		return undefined;
	}
}

/** The longest prefix of a JSON object that closes into valid JSON. */
function partial_arguments(text: string): JsonObject | undefined {
	const direct = parse_object(text);

	if (direct !== undefined) return direct;

	const closed = close_open_json(text);

	if (closed === undefined || closed === text) return undefined;

	return parse_object(closed);
}

function close_open_json(text: string): string | undefined {
	const open: string[] = [];
	let in_string = false;
	let escaped = false;

	for (const character of text) {
		if (in_string) {
			if (escaped) {
				escaped = false;
				continue;
			}

			if (character === '\\') {
				escaped = true;
				continue;
			}

			if (character === '"') in_string = false;
			continue;
		}

		if (character === '"') {
			in_string = true;
			continue;
		}

		if (character === '{' || character === '[') {
			open.push(character);
			continue;
		}

		if (character === '}' || character === ']') open.pop();
	}

	if (escaped) return undefined;

	let closed = in_string ? `${text}"` : text;

	for (let index = open.length - 1; index >= 0; index -= 1)
		closed += open[index] === '{' ? '}' : ']';

	return closed;
}

/** Replace lone UTF-16 surrogates, which some providers reject. */
export function sanitize_surrogates(text: string): string {
	let result = '';
	let index = 0;

	while (index < text.length) {
		const code = text.charCodeAt(index);

		if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(index + 1);

			if (next >= 0xdc00 && next <= 0xdfff) {
				result += text[index];
				result += text[index + 1];
				index += 2;
				continue;
			}

			result += '\uFFFD';
			index += 1;
			continue;
		}

		if (code >= 0xdc00 && code <= 0xdfff) {
			result += '\uFFFD';
			index += 1;
			continue;
		}

		result += text[index];
		index += 1;
	}

	return result;
}
