import type { QueuedItem } from '@svarness/domain';
import { is_prompt } from '@svarness/domain';
import { message_display } from './team-message.ts';

export const queue_rows = (items: readonly QueuedItem[]) =>
	items.map(({ id, text, images, kind, delivery }) => {
		const display = message_display(delivery, text);

		const preview = display
			? display.sender + ': ' + display.body
			: text;

		return {
			id,
			recallable: is_prompt(delivery),
			text: preview.replace(/\s+/g, ' '),
			images: images.length,
			kind,
		};
	});
