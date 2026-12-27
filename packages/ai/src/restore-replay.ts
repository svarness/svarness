import { adapter_for } from './adapters.ts';
import {
	is_reasoning_detail,
	reasoning_content_fields,
	response_replay,
} from './replay.ts';
import type {
	Api,
	AssistantMessage,
	JsonValue,
	ReasoningReplay,
} from './types.ts';
import {
	is_object,
	is_string,
	text_of,
	type WireObject,
} from './wire-values.ts';

// Older sessions put a whole provider record inside a signature string.
// Only parse at the history boundary, never during streaming or requests.
function legacy_json(value: string): JsonValue | undefined {
	try {
		return JSON.parse(value);
	} catch {
		return undefined;
	}
}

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

/** Normalize a freshly loaded assistant block before it enters the conversation. */
export function restore_block(
	api: Api,
	block: AssistantMessage['content'][number],
) {
	if (!is_object(block)) return;

	const { thinkingSignature, textSignature, thoughtSignature } =
		block;

	const legacy =
		thinkingSignature || textSignature || thoughtSignature
			? adapter_for(api)?.legacy_signatures
			: undefined;

	delete block.thinkingSignature;
	delete block.textSignature;
	delete block.thoughtSignature;

	if (!is_string(block.signature)) delete block.signature;

	if (block.type === 'toolCall') {
		if (legacy?.toolCall && is_string(thoughtSignature))
			block.signature ??= thoughtSignature;
	} else if (block.type === 'text') {
		if (legacy?.text && is_string(textSignature))
			block.signature ??= textSignature;

		const record =
			block.replay ??
			(legacy?.thinking === 'responses' && is_string(textSignature)
				? legacy_json(textSignature)
				: undefined);

		if (is_object(record) && is_string(record.id))
			block.replay = { id: record.id, phase: text_of(record.phase) };
		else delete block.replay;
	} else if (block.replay) {
		block.replay = restored_reasoning(block.replay);
	} else if (is_string(thinkingSignature)) {
		switch (legacy?.thinking) {
			case 'opaque':
				block.signature ??= thinkingSignature;
				break;
			case 'responses': {
				const item = legacy_json(thinkingSignature);

				if (is_object(item) && item.type === 'reasoning')
					block.replay = response_replay(item);
				break;
			}

			case 'completions':
				block.replay = restored_reasoning(
					thinkingSignature.startsWith('[')
						? {
								kind: 'details',
								details: legacy_json(thinkingSignature),
							}
						: { kind: 'field', field: thinkingSignature },
				);
		}
	}
}
