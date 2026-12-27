import type {
	AssistantMessage,
	ReasoningDetail,
	ReasoningReplay,
} from './types.ts';
import {
	is_number,
	is_object,
	is_string,
	text_of,
	type WireObject,
} from './wire-values.ts';

/** In the order preferred by Chat Completions. */
export const reasoning_content_fields = [
	'reasoning_content',
	'reasoning',
	'reasoning_text',
] as const;

export function response_replay({
	encrypted_content,
	...item
}: WireObject): ReasoningReplay {
	return {
		kind: 'response',
		item,
		encrypted: text_of(encrypted_content),
	};
}

export function is_reasoning_detail(
	value: unknown,
): value is ReasoningDetail {
	if (!is_object(value)) return false;

	if (!valid_common_detail(value)) return false;

	switch (value.type) {
		case 'reasoning.summary':
			return is_string(value.summary);
		case 'reasoning.encrypted':
			return is_string(value.data);
		case 'reasoning.text':
			return (
				is_string(value.text) &&
				(value.signature == null || is_string(value.signature))
			);
		default:
			return false;
	}
}

export function valid_common_detail(value: WireObject): boolean {
	return (
		(value.id == null || is_string(value.id)) &&
		(value.format == null || is_string(value.format)) &&
		(value.index == null || is_number(value.index))
	);
}

type Block = AssistantMessage['content'][number];

type Copy = <T>(value: T) => T;

type Opaque = (value: string) => string | undefined;

function saved_details(
	details: ReasoningDetail[],
	copy: Copy,
	opaque: Opaque,
) {
	const saved: ReasoningDetail[] = [];

	for (const detail of details) {
		if (detail.type === 'reasoning.encrypted') {
			const { data, ...fields } = detail;

			if (opaque(data) !== undefined)
				saved.push({ ...copy(fields), data });
		} else if (detail.type === 'reasoning.text') {
			const { signature, ...fields } = detail;
			const clean = copy(fields);

			if (signature && clean.text === fields.text)
				saved.push({ ...clean, signature: opaque(signature) });
			else saved.push(clean);
		} else saved.push(copy(detail));
	}

	return saved;
}

function saved_reasoning(
	replay: ReasoningReplay,
	copy: Copy,
	opaque: Opaque,
): ReasoningReplay | undefined {
	switch (replay.kind) {
		case 'field':
			return replay;
		case 'details': {
			const details = saved_details(replay.details, copy, opaque);

			return details.length
				? { kind: 'details', details }
				: undefined;
		}

		case 'response': {
			const { item, encrypted } = replay;

			if (encrypted !== undefined && opaque(encrypted) === undefined)
				return;

			return { kind: 'response', item: copy(item), encrypted };
		}
	}
}

/** Only assistant blocks have provider metadata. Everything else, including
 * arbitrary argument objects, goes through the ordinary redactor. */
export function saved_block(
	block: Block,
	copy: Copy,
	opaque: Opaque,
): Block {
	if (block.type === 'thinking') {
		const { signature, replay, ...fields } = block;
		const clean = copy(fields);

		return {
			...clean,
			signature:
				signature && clean.thinking === fields.thinking
					? opaque(signature)
					: undefined,
			replay: replay && saved_reasoning(replay, copy, opaque),
		};
	}

	if (block.type === 'text') {
		const { signature, ...fields } = block;
		const clean = copy(fields);

		return {
			...clean,
			signature:
				signature && clean.text === fields.text
					? opaque(signature)
					: undefined,
		};
	}

	const { signature, ...fields } = block;

	return {
		...copy(fields),
		signature: signature && opaque(signature),
	};
}
