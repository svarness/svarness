import type { Message } from '@svarness/ai';

const chars_per_token = 4;
export const image_tokens = 1200;

export const size_tokens = (size: number) =>
	Math.ceil(size / chars_per_token);

export const text_tokens = (text: string) => size_tokens(text.length);

export function content_tokens(content: Message['content']) {
	if (!Array.isArray(content)) return text_tokens(content);

	let size = 0;

	for (const block of content) {
		switch (block.type) {
			case 'text':
				size += block.text.length;
				break;
			case 'thinking':
				size += block.thinking.length;
				break;
			case 'toolCall':
				size +=
					block.name.length + JSON.stringify(block.arguments).length;
				break;
			case 'image':
				size += image_tokens * chars_per_token;
		}
	}

	return size_tokens(size);
}
