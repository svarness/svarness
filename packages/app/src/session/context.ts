import type { Conversation } from '@svarness/core';
import type {
	ChatMessage,
	RequestRecord,
	Thinking,
} from '@svarness/domain';
import { keep_opaque, redact_text } from '@svarness/local';
import { stored_tool_rounds } from '@svarness/model';
import {
	redaction_snapshot,
	type Redact,
} from '@svarness/observability';
import { locate_request, message_request } from '@svarness/rules';

const masked = new WeakMap<unknown[], unknown[]>();

function saved_rounds(messages: unknown[], mask: Redact) {
	const previous = masked.get(messages);

	if (previous?.length === messages.length) return previous;

	const stored = stored_tool_rounds(
		messages,
		mask.keep_opaque ?? keep_opaque,
		mask,
	);

	masked.set(messages, stored);

	return stored;
}

// Older saves can contain a redaction marker inside a signature. Recover
// the readable context without changing the stored transcript on open.
export function restore_rounds(messages: ChatMessage[]) {
	for (const { tool_context } of messages) {
		if (tool_context)
			tool_context.messages = stored_tool_rounds(
				tool_context.messages,
				keep_opaque,
			);
	}
}

function saved_thinking(thinking: Thinking, mask: Redact) {
	const { blocks, text } = thinking;

	if (!blocks?.length) return { ...thinking, text: mask(text) };

	let saved = '';

	const positions = blocks.map((block, index) => {
		const start = saved.length;
		saved += mask(text.slice(block.start, blocks[index + 1]?.start));

		return { ...block, start };
	});

	return { ...thinking, text: saved, blocks: positions };
}

const measured = new WeakMap<
	RequestRecord,
	NonNullable<ChatMessage['saved_request']>
>();

export function session_context(
	chat: Conversation,
	messages: readonly ChatMessage[],
) {
	const latest = locate_request(messages);
	let snapshot: Redact | undefined;

	const mask = () =>
		(snapshot ??= redaction_snapshot(
			chat.redact ?? ((text) => redact_text(text).text),
		));

	return (message: ChatMessage, index: number) => {
		const { tool_context, thinking } = message;

		const request =
			index === latest?.index
				? latest.request
				: message_request(message);

		if (
			request &&
			index === latest?.index &&
			!message.saved_request &&
			!measured.has(request)
		)
			measured.set(request, {
				...request,
				breakdown: chat.context_breakdown(),
			});

		return {
			thinking: thinking && saved_thinking(thinking, mask()),
			saved_request: request && (measured.get(request) ?? request),
			tool_context: tool_context && {
				messages: saved_rounds(tool_context.messages, mask()),
				text_end: tool_context.text_end,
			},
		};
	};
}
