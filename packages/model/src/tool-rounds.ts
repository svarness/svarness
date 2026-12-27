import type {
	AssistantMessage,
	ToolResultMessage,
} from '@svarness/ai';
import type { ChatMessage } from '@svarness/domain';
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

export function tool_messages(
	message: ChatMessage,
): readonly RoundMessage[] {
	const messages = message.tool_context?.messages;

	if (!messages || !v.is(pi_rounds, messages)) return [];

	// SAFETY: protocol.ts supplies Pi rounds; history preserves their
	// provider metadata as JSON. The guard checks the blocks read here.
	return messages as RoundMessage[];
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
