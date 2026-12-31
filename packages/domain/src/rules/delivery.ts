import type { ChatMessage, DeliverySource } from '../index.ts';

type Delivery = NonNullable<ChatMessage['delivery']>;

// A single model turn can contain both typed prompts and incoming mail.
export function delivery_parts(text: string, delivery: Delivery) {
	const parts: { text: string; source: Delivery[number] }[] = [];
	let offset = 0;

	for (const source of delivery) {
		if (parts.length) {
			if (!text.startsWith('\n\n', offset)) return;
			offset += 2;
		}

		parts.push({
			text: text.slice(offset, offset + source.length),
			source,
		});
		offset += source.length;
	}

	if (offset === text.length) return parts;
}

export function is_prompt(source?: DeliverySource) {
	return !source || ('prompt' in source && source.prompt);
}

export function prompt_texts(
	text: string,
	delivery?: Delivery,
): string[] {
	if (!delivery) return [text];
	const parts = delivery_parts(text, delivery);

	if (!parts) return [];

	return parts.flatMap(({ source, text }) =>
		is_prompt(source) ? [text] : [],
	);
}
