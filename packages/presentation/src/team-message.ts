import type {
	ChatMessage,
	DeliverySource,
	MessageDisplay,
} from '@svarness/domain';
import { delivery_parts } from '@svarness/domain';
import { clip_text } from './code-lines.ts';
import type { TextWidth } from './markdown/text.ts';

export function message_display(
	source: DeliverySource | undefined,
): MessageDisplay | undefined {
	return source && 'display' in source ? source.display : undefined;
}

type UserPart = Pick<ChatMessage, 'text' | 'commands'> & {
	team?: MessageDisplay;
};

export function user_message_parts({
	text,
	commands,
	delivery,
}: Pick<ChatMessage, 'text' | 'delivery' | 'commands'>): UserPart[] {
	const whole: UserPart = { text, commands };

	if (!delivery) return [whole];

	const parts = delivery_parts(text, delivery);

	if (!parts) return [whole];
	let command = 0;

	const messages = parts.map(({ text, source }) => {
		const start = command;
		command += source.commands;

		return {
			text,
			team: message_display(source),
			commands: commands?.slice(start, command),
		};
	});

	return command === (commands?.length ?? 0) ? messages : [whole];
}

export function team_message_title(
	message: MessageDisplay,
	measure: TextWidth,
	max = 80,
) {
	const who = message.heading ?? `Message from ${message.sender}`;

	if (!message.preview) return who;

	const first = message.body.split('\n', 1)[0].trim();

	if (!first) return who;

	return `${who}: ${clip_text(first, max, measure)}`;
}

export function team_message_changes(message: MessageDisplay) {
	if (!message.changes) return '';
	const { changes } = message;

	return `${changes} ${changes === 1 ? 'change' : 'changes'}`;
}
