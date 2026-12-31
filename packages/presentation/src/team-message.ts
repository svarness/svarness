import {
	team_header_pattern,
	transcript_lines,
} from '@svarness/core';
import type {
	ChatMessage,
	DeliverySource,
	MailKind,
	MessageDisplay,
} from '@svarness/domain';
import { delivery_parts } from '@svarness/domain';
import * as v from 'valibot';
import { clip_text } from './code-lines.ts';
import type { TextWidth } from './markdown/text.ts';

const team_kind_titles = {
	result: 'Result',
	question: 'Question',
	status: 'Status',
	message: 'Message',
} satisfies Record<MailKind, string>;

export type TeamSender =
	| { kind: 'agent'; name: string }
	| { kind: 'system' }
	| { kind: 'coordinator' };

type TeamReport = {
	id: string;
	reply_to?: string;
	kind: MailKind;
	sender: TeamSender;
	body: string;
	changes: number;
};

export type TeamMessage =
	| TeamReport
	| ({ kind: 'peer' } & MessageDisplay);

const is_team_kind = (kind: string): kind is MailKind =>
	Object.hasOwn(team_kind_titles, kind);

const report_marker_line =
	/^::(?:(?:command|change|view|widget|skill)\([^)\n]*\)|check)[ \t]*$/;

function sender_of(who: string, quoted?: string): TeamSender {
	if (who === 'the system') return { kind: 'system' };

	if (who === 'the coordinator') return { kind: 'coordinator' };

	try {
		return { kind: 'agent', name: String(JSON.parse(quoted ?? '')) };
	} catch {
		return { kind: 'agent', name: quoted ?? '' };
	}
}

export function parse_team_message(
	text: string,
): TeamReport | undefined {
	const found = team_header_pattern.exec(text);

	if (!found || !is_team_kind(found[2])) return undefined;

	let changes = 0;
	const kept: string[] = [];

	for (const line of transcript_lines(text.slice(found[0].length))) {
		if (found[2] === 'result' && report_marker_line.test(line)) {
			if (line.startsWith('::change(')) changes++;
		} else if (line || kept.at(-1)) kept.push(line);
	}

	return {
		id: found[1],
		reply_to: found[5],
		kind: found[2],
		sender: sender_of(found[3], found[4]),
		body: kept.join('\n').trim(),
		changes,
	};
}

const peer_content = v.pipe(
	v.string(),
	v.parseJson(),
	v.object({
		from: v.object({ name: v.string() }),
		text: v.string(),
	}),
);

export function message_display(
	source: DeliverySource | undefined,
	body: string,
): MessageDisplay | undefined {
	if (!source || 'team' in source) return;

	if ('display' in source) return source.display;

	if (source.peer !== true) return source.peer;

	// Peer instructions can span lines. The JSON letter is always last.
	const parsed = v.safeParse(
		peer_content,
		body.slice(body.lastIndexOf('\n') + 1),
	);

	if (!parsed.success) return;
	const { from, text } = parsed.output;

	return { sender: from.name, body: text };
}

function delivered_message(
	source: DeliverySource,
	body: string,
): TeamMessage | undefined {
	if ('team' in source)
		return source.team ? parse_team_message(body) : undefined;

	const display = message_display(source, body);

	if (display) return { kind: 'peer', ...display };
}

type UserPart = Pick<ChatMessage, 'text' | 'commands'> & {
	team?: TeamMessage;
};

export function user_message_parts({
	text,
	commands,
	delivery,
}: Pick<ChatMessage, 'text' | 'delivery' | 'commands'>): UserPart[] {
	const whole: UserPart = { text, commands };

	if (!delivery) {
		if (!text.includes('\n\n')) whole.team = parse_team_message(text);

		return [whole];
	}

	const parts = delivery_parts(text, delivery);

	if (!parts) return [whole];
	let command = 0;

	const messages = parts.map(({ text, source }) => {
		const start = command;
		command += source.commands;

		return {
			text,
			team: delivered_message(source, text),
			commands: commands?.slice(start, command),
		};
	});

	return command === (commands?.length ?? 0) ? messages : [whole];
}

function legacy_title(message: TeamReport) {
	const { sender, reply_to } = message;

	const question =
		message.kind === 'question' ? ` • ${message.id}` : '';

	const link =
		question + (reply_to ? ` • in reply to ${reply_to}` : '');

	if (sender.kind === 'agent')
		return `${team_kind_titles[message.kind]} from agent ${sender.name}${link}`;

	return (
		(sender.kind === 'system'
			? 'From the system'
			: 'From the coordinator') + link
	);
}

export function team_message_title(
	message: TeamMessage,
	measure: TextWidth,
	max = 80,
) {
	const who =
		message.kind === 'peer'
			? (message.heading ?? `Message from ${message.sender}`)
			: legacy_title(message);

	const preview =
		message.kind === 'peer'
			? message.preview
			: message.sender.kind !== 'agent';

	if (!preview) return who;

	const first = message.body.split('\n', 1)[0].trim();

	if (!first) return who;

	return `${who}: ${clip_text(first, max, measure)}`;
}

export function team_message_changes(message: TeamMessage) {
	if (!message.changes) return '';
	const { changes } = message;

	return `${changes} ${changes === 1 ? 'change' : 'changes'}`;
}
