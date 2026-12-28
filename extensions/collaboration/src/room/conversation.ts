import type { ViewNode } from 'svarness';
import { human_member } from '../identity.ts';
import type { RoomPost } from '../types.ts';
import type { Channel, Workspace } from '../workspace.ts';
import {
	button,
	clock,
	display_name,
	fit,
	text,
	type Tone,
} from './layout.ts';
import { compact_id, preview } from './view.ts';

type Entry = Channel['entries'][number];

const author_tones: Tone[] = ['accent', 'success', 'warning'];

function byline(
	lead: ViewNode,
	time: number,
	action?: ViewNode,
): ViewNode {
	return {
		type: 'row',
		gap: 1,
		children: [
			{ ...lead, grow: 1 },
			...(action ? [action] : []),
			{ ...text(clock(time), 'muted'), width: 5 },
		],
	};
}

// Decorate references in prose only. Code samples must copy exactly as posted.
function message(body: string, target?: string): ViewNode {
	const content = body.replace(
		/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|(^|\s)(@(?:"(?:\\.|[^"\\\n])*"|[\p{L}\p{N}_./-]*[\p{L}\p{N}_/-]))/gu,
		(match, code, space, ref) =>
			code || ref.includes('`') ? match : space + '`' + ref + '`',
	);

	if (!target) return { type: 'markdown', content };

	const mention =
		'`@' + target.replace(/^@/, '').replaceAll('`', '') + '`';

	const gap = /^(?:```|~~~|#|>|[-*] |\d+\. )/.test(body)
		? '\n\n'
		: ' ';

	return { type: 'markdown', content: mention + gap + content };
}

function plan_label(
	kind: string,
	owner?: string,
	status?: string,
	delivery?: string,
) {
	const title = owner ? kind + ': ' + owner : kind;

	const details = [status, delivery && 'notice ' + delivery]
		.filter(Boolean)
		.join(' • ');

	return details ? title + ' │ ' + details : title;
}

function plan_event(
	entry: Entry,
	names: Map<string, string>,
): ViewNode | undefined {
	const { post, activity } = entry;
	const change = post.metadata;

	if (!change) return;

	const owner =
		change.owner && (names.get(change.owner) ?? 'Former member');

	const current =
		activity?.task.latest.id === post.id ? activity : undefined;

	const status = change.report ?? current?.status;

	const tone =
		status === 'verified'
			? 'success'
			: status === 'blocked' || status === 'review'
				? 'warning'
				: 'accent';

	const kind = change.report ? 'Report' : display_name(change.kind);

	return text(
		plan_label(kind, owner, status, current?.delivery),
		tone,
		true,
	);
}

const assistant = (post: RoomPost) => post.role === 'assistant';

function same_group(previous: RoomPost | undefined, post: RoomPost) {
	return (
		previous?.sender === post.sender &&
		assistant(previous) === assistant(post) &&
		!post.reply_to &&
		!post.metadata &&
		!previous.metadata
	);
}

function direct_messages(state: Workspace, peer: string): ViewNode[] {
	const rows: ViewNode[] = [];
	let last: string | undefined;

	for (const item of state.messages) {
		if (last !== item.sender) {
			if (last) rows.push(text(''));
			const mine = item.sender === state.self;
			rows.push(
				byline(
					text(mine ? 'You' : peer, mine ? 'user' : 'accent', true),
					item.time,
				),
			);
		}

		rows.push(message(item.text));
		last = item.sender;
	}

	return rows.length
		? rows
		: [
				text(
					'Only messages sent from Direct messages appear here.',
					'muted',
				),
			];
}

function shared_plan(state: Workspace, channel: Channel): ViewNode[] {
	const rows: ViewNode[] = [];

	for (const item of channel.plan.items.values()) {
		const task = channel.tasks.get(item.id);

		const owner =
			item.owner && (state.names.get(item.owner) ?? 'Former member');

		rows.push(
			button(
				'plan:' + item.id,
				plan_label(display_name(item.kind), owner, task?.status),
				() => state.go({ kind: 'channel' }, item.latest.id),
			),
			message(item.latest.text),
		);

		if (task?.review)
			rows.push(text('Review: ' + preview(task.review), 'warning'));

		if (item.last_report)
			rows.push(
				text('Last report: ' + preview(item.last_report), 'muted'),
			);
		rows.push(text(''));
	}

	return rows;
}

function reply_label(
	entry: Entry,
	selected: boolean,
	grouped: boolean,
) {
	if (selected) return 'Cancel reply';
	const count = entry.thread.length - 1;

	if (!entry.post.reply_to && count) {
		if (entry.post.metadata)
			return count + (count === 1 ? ' update' : ' updates');

		return count + (count === 1 ? ' reply' : ' replies');
	}

	return grouped ? '↩' : '↩ Reply';
}

function thread_details(state: Workspace, entry: Entry): ViewNode {
	const { post } = entry;

	return {
		type: 'section',
		id: 'details:' + post.id,
		label:
			'Thread: @' + post.author + ' • ' + compact_id(post.sender),
		open: state.show_thread,
		on_toggle(open) {
			state.show_thread = open;
		},
		children: [text(entry.detail, 'muted')],
	};
}

export function conversation(
	state: Workspace,
	width: number,
): ViewNode[] {
	const { channel, member, room, self, page, names } = state;

	if (page.kind === 'direct')
		return direct_messages(
			state,
			names.get(page.peer.id) ?? display_name(page.peer.name),
		);

	if (!room || !channel)
		return [
			text(
				'Select a room, create one or choose a direct message recipient.',
				'muted',
			),
		];

	if (page.kind === 'overview')
		return [
			text(channel.overview({ self, live: () => state.live }).detail),
		];

	if (page.kind === 'plan') return shared_plan(state, channel);
	const rows: ViewNode[] = [];

	const tones = new Map(
		room.members.map((m, i) => [
			m.id,
			author_tones[i % author_tones.length],
		]),
	);

	const human = human_member(room);

	const mine = (post: RoomPost) =>
		post.sender === human?.id ||
		(post.sender === self && !assistant(post));

	const author = (post: RoomPost) =>
		mine(post)
			? 'You'
			: (names.get(post.sender) ?? display_name(post.author));

	let previous: RoomPost | undefined;

	for (const entry of channel.entries) {
		const { post, results, thread, open } = entry;
		const sender = mine(post) && human ? human.id : post.sender;

		if (member && sender !== member.id) continue;
		const selected = state.thread === post.id;

		const parent =
			post.reply_to && thread.find((p) => p.id === post.reply_to);

		const grouped = same_group(previous, post);
		const label = reply_label(entry, selected, grouped);

		const reply = button(
			'thread:' + post.id,
			label,
			() => state.go(state.page, selected ? undefined : post.id),
			selected,
		);

		const body: ViewNode[] = [];
		const event = plan_event(entry, names);

		if (event) body.push(event);

		if (parent && !event)
			body.push(
				text(
					fit(
						'┊ ' + author(parent) + ': ' + preview(parent),
						width - 3,
					),
					'muted',
				),
			);
		let mention: string | undefined;

		if (
			!post.metadata &&
			results.length &&
			(!parent || results.some((r) => r.recipient === human?.id))
		) {
			mention =
				post.target === state.host.everyone ||
				results[0].recipient === room.coordinator
					? post.target
					: (names.get(results[0].recipient) ?? post.target);
		}

		if (post.parts?.length) {
			for (const part of post.parts) {
				if (part.type === 'markdown')
					body.push(message(part.content, mention));
				else body.push(part);
				mention = undefined;
			}

			body.push(
				button('expand:' + post.id, 'Full screen', () => {
					state.preview = post.id;
					state.view.focus('preview');
				}),
			);
		} else body.push(message(post.text, mention));

		if (open) body.push(text('Open question', 'warning'));

		if (selected) body.push(thread_details(state, entry));

		if (previous && !grouped)
			rows.push({ ...text(''), id: 'gap:' + post.id });

		const tone = mine(post)
			? 'user'
			: (tones.get(post.sender) ?? 'muted');

		const name = fit(
			author(post),
			Math.max(1, width - label.length - 12),
		);

		const lead = grouped
			? { type: 'column' as const, children: body }
			: text(name, tone, true);

		const line = byline(lead, post.time, reply);
		rows.push({
			type: 'column',
			id: 'body:' + post.id,
			children: grouped ? [line] : [line, ...body],
		});
		previous = post;
	}

	return rows.length
		? rows
		: [
				text(
					member
						? `No posts from @${member.alias}.`
						: 'Write to the coordinator or start with @name or @all. Use /room post in chat for a quiet update.',
					'muted',
				),
			];
}
