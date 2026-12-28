import type {
	ChatMessage,
	ImageAttachment,
	UserInput,
} from '@svarness/domain';
import { chip_token, replace_chips } from './image-chips.ts';
import { skill_marker } from './markers.ts';
import { team_header_pattern } from './team-header.ts';

export function joined_message(
	taken: readonly UserInput[],
): ChatMessage {
	const images: ImageAttachment[] = [];

	const texts = taken.map((item) => {
		const labels = [];

		for (const image of item.images ?? []) {
			images.push({ ...image });
			labels.push(chip_token(images.length));
		}

		return replace_chips(item.text.trim(), labels);
	});

	const text = texts.join('\n\n');
	const commands = taken.flatMap((item) => item.commands ?? []);
	const user: ChatMessage = { role: 'user', text };

	if (taken.length === 1 && taken[0].skill)
		user.skill = taken[0].skill;

	if (images.length) user.images = images;

	if (commands.length)
		user.commands = commands.map((c) => ({ ...c }));

	const has_mail = taken.some((item) => item.delivery);

	if (has_mail || team_header_pattern.test(text))
		user.delivery = taken.map((item, i) => ({
			length: texts[i].length,
			commands: item.commands?.length ?? 0,
			...(item.delivery ?? { team: false }),
		}));

	return user;
}

export function record_round(
	reply: ChatMessage,
	round: readonly unknown[],
) {
	reply.tool_context ??= { messages: [], text_end: 0 };
	reply.tool_context.messages.push(...round);
	reply.tool_context.text_end = reply.text.length;
}

const initial_text = (user: ChatMessage) =>
	user.skill ? skill_marker(user.skill.name) : '';

export const untouched = (reply: ChatMessage, user: ChatMessage) =>
	reply.text === initial_text(user) &&
	!reply.tool_context &&
	!reply.reads?.length &&
	!reply.changes?.length &&
	!reply.commands?.length &&
	!reply.views?.length;

export const empty_reply = (user: ChatMessage): ChatMessage => ({
	role: 'assistant',
	text: initial_text(user),
	thinking: { text: '', started_at: Date.now() },
});
