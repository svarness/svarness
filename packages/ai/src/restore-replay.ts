import {
	is_reasoning_detail,
	reasoning_content_fields,
} from './replay.ts';
import type { AssistantMessage, ReasoningReplay } from './types.ts';
import {
	is_object,
	is_string,
	text_of,
	type WireObject,
} from './wire-values.ts';

function restored_reasoning(
	value: WireObject | undefined,
): ReasoningReplay | undefined {
	if (!is_object(value)) return;

	if (
		value.kind === 'response' &&
		is_object(value.item) &&
		value.item.type === 'reasoning'
	)
		return {
			kind: 'response',
			item: value.item,
			encrypted: text_of(value.encrypted),
		};

	if (
		value.kind === 'details' &&
		Array.isArray(value.details) &&
		value.details.length &&
		value.details.every(is_reasoning_detail)
	)
		return { kind: 'details', details: value.details };

	if (value.kind === 'field') {
		const field = reasoning_content_fields.find(
			(name) => name === value.field,
		);

		if (field) return { kind: 'field', field };
	}
}

/** Rebuild the current block shape so unrecognised metadata never reaches a provider. */
export function restore_block(
	block: AssistantMessage['content'][number],
): AssistantMessage['content'][number] {
	const { type } = block;
	const signature = text_of(block.signature);

	switch (type) {
		case 'thinking':
			return {
				type,
				signature,
				thinking: block.thinking,
				redacted: block.redacted,
				replay: restored_reasoning(block.replay),
			};
		case 'text': {
			const { text, replay } = block;

			return {
				type,
				text,
				signature,
				replay:
					is_object(replay) && is_string(replay.id)
						? { id: replay.id, phase: text_of(replay.phase) }
						: undefined,
			};
		}

		case 'toolCall': {
			const { id, name, namespace, argumentsError } = block;

			return {
				type,
				id,
				name,
				namespace,
				arguments: block.arguments,
				argumentsError,
				signature,
			};
		}
	}
}
