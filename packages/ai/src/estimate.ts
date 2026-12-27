// Provider request budgeting, following pi-ai 1.10.0's utils/estimate and
// api/simple-options. This estimates the space a provider will accept, not
// the token count displayed by the host.
import { normalize_context } from './helpers.ts';
import { system_text } from './other-shared.ts';
import type {
	Context,
	Message,
	Model,
	SimpleStreamOptions,
} from './types.ts';

const chars_per_token = 3.5;
const image_chars = 4800;
const safety_tokens = 4096;
const safety_ratio = 0.15;
const min_ratio_margin_output = 32768;

function tools_tokens(tools: readonly unknown[] | undefined) {
	return tools?.length
		? Math.ceil(JSON.stringify(tools).length / chars_per_token)
		: 0;
}

function message_tokens(message: Message) {
	if (message.role === 'system')
		return (
			Math.ceil(system_text(message).length / chars_per_token) +
			tools_tokens(message.toolsAdded) +
			tools_tokens(message.toolsRemoved)
		);

	if (!Array.isArray(message.content))
		return Math.ceil(message.content.length / chars_per_token);

	let chars = 0;

	for (const block of message.content) {
		switch (block.type) {
			case 'text':
				chars += block.text.length;
				break;
			case 'image':
				chars += image_chars;
				break;
			case 'thinking':
				chars += block.thinking.length;
				break;
			case 'toolCall':
				chars +=
					block.name.length + JSON.stringify(block.arguments).length;
		}
	}

	return Math.ceil(chars / chars_per_token);
}

function context_tokens(messages: Message[]) {
	let latest = -Infinity;
	let total = 0;
	let start = 0;

	// Usage covers the prefix unless a newer message (e.g. a compaction
	// summary) was inserted before the response that reported it.
	for (const [index, message] of messages.entries()) {
		latest = Math.max(latest, message.timestamp);

		if (
			message.role !== 'assistant' ||
			message.timestamp < latest ||
			message.stopReason === 'aborted' ||
			message.stopReason === 'error'
		)
			continue;

		const usage = message.usage;

		const tokens =
			usage.totalTokens ||
			usage.input + usage.output + usage.cacheRead + usage.cacheWrite;

		if (tokens > 0) {
			total = tokens;
			start = index + 1;
		}
	}

	for (let i = start; i < messages.length; i++)
		total += message_tokens(messages[i]);

	return total;
}

/** Keep a margin for differences between local and provider tokenization. */
export function reply_room(window: number, messages: Message[]) {
	if (window <= 0) return Infinity;

	const input = context_tokens(messages);
	const remaining = window - input;

	const room =
		remaining -
		Math.max(safety_tokens, Math.ceil(input * safety_ratio));

	if (room >= min_ratio_margin_output) return room;

	// On small or nearly full windows relax only the proportional margin.
	return Math.max(
		1,
		Math.min(min_ratio_margin_output, remaining - safety_tokens),
	);
}

export function with_reply_cap(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
): SimpleStreamOptions {
	// Radius forwards the caller's options. Anthropic fits the combined
	// thinking and answer budget when constructing the request.
	if (
		model.api === 'pi-messages' ||
		model.api === 'anthropic-messages'
	)
		return options;

	return {
		...options,
		maxTokens: Math.min(
			options.maxTokens ?? model.maxTokens,
			reply_room(
				model.contextWindow,
				normalize_context(context).messages,
			),
		),
	};
}
