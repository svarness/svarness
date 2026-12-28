import type { ExtensionFeed, ExtensionFeedRow } from 'svarness';
import {
	room_activity,
	task_activity,
	type TaskActivity,
} from '../activity.ts';
import { room_plan } from '../plan/index.ts';
import type {
	RoomParticipant,
	RoomPost,
	RoomRecord,
	RoomStore,
} from '../types.ts';
import {
	channel_label,
	compact_id,
	post_detail,
	question_label,
	room_help,
	task_summary,
} from './view.ts';

export type RoomWatch = (
	listener: (room?: RoomRecord) => void,
) => () => void;

export function live_room(
	room: RoomRecord,
	watch: RoomWatch,
	title: string,
	empty: string,
	read: (current: RoomRecord) => ExtensionFeedRow[],
): ExtensionFeed {
	return {
		kind: 'feed',
		title: title + ' › ' + room.name,
		empty,
		subscribe: (publish) =>
			watch((current) =>
				publish(current?.id === room.id ? read(current) : undefined),
			),
	};
}

export function threads(posts: RoomPost[]) {
	const by_id = new Map<string, RoomPost[]>();
	const latest = new Set<RoomPost[]>();

	for (const post of posts) {
		const thread = (post.reply_to && by_id.get(post.reply_to)) || [];
		thread.push(post);
		by_id.set(post.id, thread);
		latest.delete(thread);
		latest.add(thread);
	}

	return [...latest].reverse();
}

type Presence = {
	self: string;
	live: () => ReadonlyMap<string, RoomParticipant> | undefined;
};

function overview(
	room: RoomRecord,
	tasks: ReadonlyMap<string, TaskActivity>,
	open: RoomPost[],
	{ self, live }: Presence,
): ExtensionFeedRow {
	const members = room_activity(room, self, live());
	const online = members.filter((m) => m.presence === 'online');

	const detail = members.map((member, i) => {
		const { id, alias, kind, presence, agent_status } = member;

		return [
			`@${alias}: ${kind} │ ${presence} • ${compact_id(id)}`,
			room.members[i].responsibility,
			agent_status && 'Local agent: ' + agent_status,
		]
			.filter(Boolean)
			.join(' │ ');
	});

	const summary: string[] = [];
	detail.push(
		'',
		'Listening: ' +
			(room.listening ? 'on' : 'off') +
			' │ /room listen',
		'Online means reachable. Only room posts and reports show work.',
	);

	if (open.length) {
		detail.push('', 'Open questions');

		for (const post of open) detail.push(question_label(room, post));
	}

	if (tasks.size) {
		detail.push('', 'Tasks (shared reports only)');
		const counts = new Map<string, number>();

		for (const activity of tasks.values()) {
			const { status } = activity;
			counts.set(status, (counts.get(status) ?? 0) + 1);
			detail.push(task_summary(activity, 'overview'));
		}

		for (const [state, count] of counts)
			summary.push(count + ' ' + state);
	}

	summary.push(
		online.length + '/' + members.length + ' online',
		'Open questions: ' + open.length,
	);
	detail.push('', room_help, '/room reply to notify the author');

	return {
		id: 'members:' + room.id,
		label: summary.join('  '),
		detail: detail.join('\n'),
	};
}

type ChannelStore = Pick<RoomStore, 'history' | 'room_outcomes'>;

export function channel_snapshot(
	store: ChannelStore,
	current: RoomRecord,
) {
	const posts = store.history(current.id, { structured: true });
	const outcomes = store.room_outcomes(current.id);
	const plan = room_plan(posts);
	const tasks = task_activity(current, plan, outcomes);
	const answered = new Set(posts.map((post) => post.reply_to));

	const open = new Set(
		posts.filter((post) =>
			post.metadata
				? plan.items.get(post.id)?.kind === 'question'
				: post.text.trimEnd().endsWith('?') && !answered.has(post.id),
		),
	);

	// Share one expansion per thread, even when its posts are interleaved.
	const details = new Map<
		string,
		{ detail: string; thread: RoomPost[] }
	>();

	for (const thread of threads(posts)) {
		const linked = new Set<TaskActivity>();

		const history = thread.map((post) => {
			const activity = tasks.get(post.metadata?.item ?? post.id);

			if (activity) linked.add(activity);

			return post_detail(current, post, outcomes.get(post.id) ?? []);
		});

		const detail = [
			...Array.from(linked, (activity) =>
				task_summary(activity, 'thread'),
			),
			...history,
		].join('\n\n');

		const shared = { detail, thread };

		for (const post of thread) details.set(post.id, shared);
	}

	const entries = posts.map((post) => {
		const activity = tasks.get(post.metadata?.item ?? post.id);
		const results = outcomes.get(post.id) ?? [];

		return {
			post,
			results,
			activity,
			open: open.has(post),
			...details.get(post.id)!,
		};
	});

	return {
		entries,
		tasks,
		plan,
		questions: open.size,
		overview: (presence: Presence) =>
			overview(current, tasks, [...open], presence),
	};
}

export function room_feed(
	store: ChannelStore,
	room: RoomRecord,
	watch: RoomWatch,
	presence?: Presence,
) {
	return live_room(
		room,
		watch,
		'Channel',
		'Waiting for posts…',
		(current) => {
			const snapshot = channel_snapshot(store, current);

			const rows = snapshot.entries
				.toReversed()
				.map(({ post, results, activity, open, detail }) => ({
					id: post.id,
					label: channel_label(
						current,
						post,
						results,
						open,
						activity,
					),
					detail,
				}));

			if (presence) rows.unshift(snapshot.overview(presence));

			return rows;
		},
	);
}
