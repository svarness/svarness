import { adapter_for } from './adapters.ts';
import type { Api, AssistantMessage, JsonValue } from './types.ts';
import { is_object, is_string } from './wire-values.ts';

type Block = AssistantMessage['content'][number];

type Mask = (text: string) => string;

type Opaque = (value: string) => string | undefined;

// A Responses item and a Completions reasoning_details array both mix
// readable text with provider bytes. Only direct fields of those items are
// opaque, never a similarly named field in a summary or tool argument.
function reasoning_signature(
	value: string,
	kind: 'responses' | 'completions',
	mask: Mask,
	opaque: Opaque,
) {
	let parsed: JsonValue;

	try {
		parsed = JSON.parse(value);
	} catch {
		// Completions can also record just the name of a reasoning field.
		return mask(value);
	}

	// The signature may span several Completions items. Losing one item
	// must not lose the rest of the round.
	function item(part: JsonValue) {
		if (!is_object(part)) return part;
		let field: string | undefined;

		if (kind === 'responses' && part.type === 'reasoning')
			field = 'encrypted_content';

		if (kind === 'completions' && part.type === 'reasoning.encrypted')
			field = 'data';

		if (
			kind === 'completions' &&
			part.type === 'reasoning.text' &&
			is_string(part.text)
		) {
			field = 'signature';

			if (mask(part.text) !== part.text) delete part.signature;
		}

		if (field) {
			const bytes = part[field];

			if (is_string(bytes) && opaque(bytes) === undefined) return;
			fields.set(part, field);
		}

		return part;
	}

	const fields = new Map<object, string>();

	const kept =
		kind === 'completions' && Array.isArray(parsed)
			? parsed.map(item).filter((part) => part !== undefined)
			: item(parsed);

	if (kept === undefined || (Array.isArray(kept) && !kept.length))
		return;

	return JSON.stringify(kept, function (key, part: JsonValue) {
		return is_string(part) && fields.get(this) !== key
			? mask(part)
			: part;
	});
}

/** Only called for direct assistant content blocks, not arbitrary JSON. */
export function replay_signature(
	api: Api,
	block: Block,
	mask: Mask,
	opaque: Opaque,
) {
	const signatures = adapter_for(api)?.signatures;

	if (!signatures) return;

	// Signed plaintext cannot be paired with a changed transcript.
	const signed = (text: string, value: string) =>
		mask(text) === text ? opaque(value) : undefined;

	if (
		block.type === 'thinking' &&
		is_string(block.thinkingSignature)
	) {
		const value = block.thinkingSignature;

		return {
			key: 'thinkingSignature',
			value:
				signatures.thinking === 'opaque'
					? signed(block.thinking, value)
					: reasoning_signature(
							value,
							signatures.thinking,
							mask,
							opaque,
						),
		};
	}

	if (
		block.type === 'text' &&
		signatures.text &&
		is_string(block.textSignature)
	)
		return {
			key: 'textSignature',
			value: signed(block.text, block.textSignature),
		};

	if (
		block.type === 'toolCall' &&
		signatures.toolCall &&
		is_string(block.thoughtSignature)
	)
		return {
			key: 'thoughtSignature',
			value: opaque(block.thoughtSignature),
		};
}
