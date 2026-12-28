import { basename } from 'node:path';
import type { CommandReport } from 'svarness';
import { room_activity, type TaskActivity } from '../activity.ts';
import { alias_base } from '../identity.ts';
import { shared_report_detail } from '../report.ts';
import { everyone } from '../store/db.ts';
import type {
	ChannelOutcome,
	RoomMember,
	RoomParticipant,
	RoomPost,
	RoomRecord,
} from '../types.ts';

export const compact_id = (id: string) => id.slice(0, 8);

const post_target = (post: RoomPost) =>
	post.metadata
		? 'Plan › ' + (post.metadata.report ?? post.metadata.kind)
		: post.reply_to && post.target === everyone
			? 'Reply'
			: '@' + post.target;

export function room_message(room: RoomRecord, post: RoomPost) {
	return {
		sender: '@' + post.author + ' • #' + room.name,
		body: post.text,
	};
}

export function post_text(
	room: RoomRecord,
	post: RoomPost,
	target = post_target(post),
	text = post.text,
) {
	const prefix = `[Room ${room.name} › ${target}]`;

	const reply = post.reply_to
		? ` reply to ${compact_id(post.reply_to)}`
		: '';

	return `${prefix} @${post.author}${reply}: ${text}`;
}

export function member_detail(
	member: RoomParticipant,
	alias?: string,
) {
	const { kind, name, workspace, id, status } = member;

	if (kind === 'human') return 'Human: terminal notification';

	const detail =
		kind === 'agent'
			? status
			: `${compact_id(id)} • ${basename(workspace)}`;

	if (!alias) return detail ?? '';

	return [
		kind === 'agent' ? 'Agent' : 'Session',
		alias !== alias_base(name) && name,
		kind === 'session' && detail,
	]
		.filter(Boolean)
		.join(' • ');
}

export const member_label = (member: RoomMember) =>
	`@${member.alias}: ${member_detail(member, member.alias)}`;

export function room_name_prompt(current?: RoomRecord) {
	return {
		kind: 'input' as const,
		title: current ? 'Rename room' : 'Create room',
		placeholder: 'Room name',
		value: current?.name,
		footer: current
			? 'Enter rename   Esc cancel'
			: 'Enter create   Esc cancel',
	};
}

export function invite_prompt(
	room: RoomRecord,
	choices: RoomMember[],
) {
	const names = Map.groupBy(choices, (item) => item.name);

	return {
		kind: 'pick' as const,
		title: 'Invite to #' + room.name,
		text: 'Shares room history without notifying the member.',
		empty: choices.length
			? 'No matches'
			: 'No other live sessions or agents.',
		options: choices.map((item) => ({
			id: item.id,
			label: '@' + item.alias,
			description: [
				item.alias !== alias_base(item.name) && item.name,
				item.kind === 'agent' ? 'Agent' : 'Session',
				basename(item.workspace),
				names.get(item.name)!.length > 1 && compact_id(item.id),
			]
				.filter(Boolean)
				.join(' • '),
			search: [item.name, item.workspace, item.kind, item.id].join(
				' ',
			),
		})),
	};
}

const roster_actions = [
	{ command: '/room list', description: 'Manage rooms' },
	{ command: '/room post', description: 'Post a silent update' },
	{ command: '/room @name', description: 'Notify a member' },
];

export const room_help = roster_actions
	.map(({ command, description }) => command + ': ' + description)
	.join(' • ');

export function room_roster(
	room: RoomRecord,
	session: string,
	online: ReadonlyMap<string, RoomParticipant>,
	everyone: string,
): CommandReport {
	const activity = room_activity(room, session, online);

	return {
		title: 'Room',
		summary: room.name + (room.listening ? ' • listening on' : ''),
		sections: [
			{
				title: 'Members',
				rows: room.members.map((member, i) => ({
					label: member_label(member),
					detail: member.responsibility,
					value:
						member.id === session
							? 'this session'
							: activity[i].presence,
					tone:
						member.id === session || activity[i].presence === 'online'
							? 'success'
							: 'muted',
				})),
			},
		],
		actions: [
			{
				command: '/room @' + everyone,
				description: 'Notify the other room members',
			},
			...roster_actions,
		],
	};
}

export const room_actions = [
	{ id: 'create', label: 'Create room' },
	{ id: 'members', label: 'Show members' },
	{ id: 'listen', label: 'Room listening' },
	{ id: 'responsibility', label: 'Set member responsibility' },
	{ id: 'history', label: 'Channel history' },
	{ id: 'post', label: 'Post update (no notification)' },
	{ id: 'share', label: 'Share a generated view' },
	{ id: 'reply', label: 'Reply to a message' },
	{ id: 'plan', label: 'Shared plan' },
	{ id: 'plan edit', label: 'Update plan' },
	{ id: 'invite', label: 'Invite agent or session' },
	{ id: 'remove', label: 'Remove member' },
	{ id: 'rename', label: 'Rename room' },
	{ id: 'leave', label: 'Leave room' },
	{ id: 'delete', label: 'Delete room' },
];

export function room_option(room: RoomRecord, active?: RoomRecord) {
	return {
		id: room.id,
		label: room.name,
		description: [
			room === active && 'active',
			`${room.members.length} in room`,
			room.members.find((member) => member.id === room.coordinator)
				?.name,
			compact_id(room.id),
		]
			.filter(Boolean)
			.join(' • '),
	};
}

export function room_menu(rooms: RoomRecord[], active?: RoomRecord) {
	return {
		kind: 'pick' as const,
		title: active
			? 'Rooms › ' +
				active.name +
				(active.listening ? ' • listening on' : '')
			: 'Rooms',
		options: [
			...rooms.map((room) => room_option(room, active)),
			...room_actions.filter(({ id }) => active || id === 'create'),
		],
	};
}

export const preview = (post: RoomPost) =>
	post.text.split(/\r?\n/, 1)[0];

function owner_label(owner: RoomMember | undefined, id?: string) {
	if (owner) return '@' + owner.alias;

	return id ? 'Former member ' + compact_id(id) : 'Unassigned';
}

export function question_label(room: RoomRecord, post: RoomPost) {
	const id = post.metadata?.owner;

	if (!id) return message_option(post).label;
	const owner = room.members.find((member) => member.id === id);

	return owner_label(owner, id) + ': ' + preview(post);
}

function assignment_label({
	task,
	owner,
	status,
	delivery,
}: TaskActivity) {
	const notice =
		delivery && (status === 'assigned' || status === 'review')
			? ' • notice ' + delivery
			: '';

	const name = owner_label(owner, task.owner);

	return `${name} │ ${status}${notice}: ${preview(task.latest)}`;
}

export function task_summary(
	{ task, owner, review, decisions, delivery }: TaskActivity,
	view: 'overview' | 'thread',
) {
	const name = owner_label(owner, task.owner);
	const report = task.last_report;

	const lines = [
		`Task ${compact_id(task.id)} │ Owner: ${name} │ ` +
			(view === 'overview'
				? preview(task.latest)
				: 'Version: ' + compact_id(task.version)),
	];

	if (review)
		lines.push(
			`Review after ${compact_id(review.id)}: ${preview(review)}`,
		);

	if (report) {
		const label =
			report.id === task.version ? 'Last report' : 'Previous report';

		lines.push(
			`${label}: ${report.metadata?.report}` +
				(view === 'overview'
					? ' │ ' + preview(report)
					: ' • ' + compact_id(report.id)),
		);
	} else lines.push('No shared report for this assignment');

	if (delivery)
		lines.push(
			(review ? 'Review' : 'Assignment') + ' delivery: ' + delivery,
		);

	if (view === 'thread')
		for (const decision of decisions)
			lines.push(
				`Decision ${compact_id(decision.id)}: ${preview(decision.latest)}`,
			);

	return lines.join('\n  ');
}

export function channel_label(
	room: RoomRecord,
	post: RoomPost,
	results: readonly ChannelOutcome[],
	open: boolean,
	activity?: TaskActivity,
) {
	const time = new Date(post.time).toTimeString().slice(0, 5);

	// Refresh the current assignment in place, leaving older versions as posted.
	if (activity?.task.latest.id === post.id)
		return assignment_label(activity) + ' • ' + time;

	if (open && post.metadata?.owner)
		return 'Open │ ' + question_label(room, post) + ' • ' + time;
	const delivery = results.length ? 'Addressed' : 'Passive';

	if (!post.metadata && post.reply_to && !results.length && !open)
		return `${preview(post)} │ @${post.author} • Reply • ${delivery} • ${time}`;

	if (post.metadata?.report)
		return `@${post.author} │ ${post.metadata.report} • ${delivery}: ${preview(post)} • ${time}`;

	const target =
		!post.metadata &&
		results.length &&
		!(post.reply_to && post.target === everyone)
			? ' to ' + post_target(post)
			: '';

	const labels = [
		open && 'Open',
		post.reply_to && !post.metadata && 'Reply',
		post.metadata && post_target(post),
		delivery + target,
	]
		.filter(Boolean)
		.join(' • ');

	return `${time} @${post.author} │ ${labels}: ${preview(post)}`;
}

export function message_option(post: RoomPost) {
	// Pickers cannot distinguish a passive post from a broadcast without outcomes.
	const kind = post.metadata ? ' │ ' + post_target(post) : '';

	return {
		id: post.id,
		label: `@${post.author}${kind}: ${preview(post)}`,
		description: compact_id(post.id),
	};
}

export function post_detail(
	room: RoomRecord,
	post: RoomPost,
	results: readonly ChannelOutcome[],
) {
	const outcomes = results.map(({ recipient, state }) => {
		const member = room.members.find((item) => item.id === recipient);

		return `Delivery to ${owner_label(member, recipient)}: ${state}`;
	});

	const target =
		post.metadata || results.length ? post_target(post) : 'Passive';

	return [
		new Date(post.time).toLocaleString(),
		compact_id(post.id) +
			' │ ' +
			post_text(room, post, target, shared_report_detail(post)),
		...outcomes,
	]
		.filter(Boolean)
		.join('\n');
}
