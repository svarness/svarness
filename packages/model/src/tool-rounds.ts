import {
	replay_signature,
	type AssistantMessage,
	type ToolResultMessage,
} from '@svarness/ai';
import type { ChatMessage, JsonValue } from '@svarness/domain';
import * as v from 'valibot';
import { content_tokens } from './token-estimates.ts';

export type RoundMessage = AssistantMessage | ToolResultMessage;

const pi_text = v.object({
	type: v.literal('text'),
	text: v.string(),
});

const pi_thinking = v.object({
	type: v.literal('thinking'),
	thinking: v.string(),
});

const pi_call = v.object({
	type: v.literal('toolCall'),
	id: v.string(),
	name: v.string(),
	arguments: v.pipe(
		v.unknown(),
		v.check((value) => !Array.isArray(value)),
		v.object({}),
	),
});

const pi_image = v.object({
	type: v.literal('image'),
	data: v.string(),
	mimeType: v.string(),
});

const pi_rounds = v.array(
	v.variant('role', [
		v.object({
			role: v.literal('assistant'),
			content: v.array(
				v.variant('type', [pi_text, pi_thinking, pi_call]),
			),
		}),
		v.object({
			role: v.literal('toolResult'),
			toolName: v.string(),
			toolCallId: v.string(),
			content: v.array(v.variant('type', [pi_text, pi_image])),
		}),
	]),
);

function checked_rounds(
	messages: unknown[] | undefined,
): readonly RoundMessage[] {
	if (!messages || !v.is(pi_rounds, messages)) return [];

	// SAFETY: protocol.ts supplies Pi rounds; history preserves their
	// provider metadata as JSON. The guard checks the blocks read here.
	return messages as RoundMessage[];
}

export function tool_messages(message: ChatMessage) {
	return checked_rounds(message.tool_context?.messages);
}

/** Keep the provider exception scoped to actual assistant blocks. */
export function stored_tool_rounds(
	messages: unknown[],
	opaque: (value: string) => string | undefined,
	mask: (text: string) => string = (text) => text,
): unknown[] {
	const signatures = new Map<
		object,
		ReturnType<typeof replay_signature>
	>();

	for (const message of checked_rounds(messages)) {
		if (message.role !== 'assistant') continue;

		for (const block of message.content) {
			const field = replay_signature(
				message.api,
				block,
				mask,
				opaque,
			);

			if (field) signatures.set(block, field);
		}
	}

	const json = JSON.stringify(
		messages,
		function (key, value: JsonValue) {
			if (v.is(v.string(), value)) {
				const field = signatures.get(this);

				return field?.key === key ? field.value : mask(value);
			}

			// Mask whole arguments too, so credential field names are visible.
			if (key === 'arguments' && value)
				return JSON.parse(mask(JSON.stringify(value)));

			return value;
		},
	);

	return JSON.parse(json);
}

export function round_tokens(messages: readonly ChatMessage[]) {
	const results: { name: string; tokens: number }[] = [];
	let calls = 0;
	let thinking = 0;
	let text = 0;

	for (const message of messages) {
		for (const part of tool_messages(message)) {
			if (part.role === 'toolResult') {
				results.push({
					name: part.toolName,
					tokens: content_tokens(part.content),
				});
				continue;
			}

			for (const block of part.content) {
				const tokens = content_tokens([block]);

				if (block.type === 'toolCall') calls += tokens;
				else if (block.type === 'thinking') thinking += tokens;
				else text += tokens;
			}
		}
	}

	return { results, calls, thinking, text };
}
