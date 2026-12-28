import { compact_id, post_detail, post_text } from '../room/view.ts';
import type {
	PlanChange,
	PlanEdit,
	RoomPost,
	RoomRecord,
} from '../types.ts';

export type PlanItem = PlanChange & {
	id: string;
	latest: RoomPost;
	versions: RoomPost[];
	last_report?: RoomPost;
	version: string;
};

export function affected_tasks(
	items: Map<string, PlanItem>,
	change: PlanChange,
) {
	const affected = new Set<string>();
	const dependents = new Map<string, string[]>();

	for (const task of items.values()) {
		if (task.kind !== 'task') continue;

		if (change.kind === 'goal') affected.add(task.id);
		else
			for (const id of task.depends) {
				const list = dependents.get(id) ?? [];
				list.push(task.id);
				dependents.set(id, list);
			}
	}

	const pending = change.item ? [change.item] : [];

	for (const id of pending)
		for (const task of dependents.get(id) ?? []) {
			if (affected.has(task)) continue;
			affected.add(task);
			pending.push(task);
		}

	return affected;
}

export function room_plan(posts: RoomPost[]) {
	const items = new Map<string, PlanItem>();
	const review = new Map<string, RoomPost>();
	let base: string | undefined;

	for (const post of posts) {
		const change = post.metadata;

		if (!change) continue;
		base = post.id;
		const id = change.item ?? post.id;
		const previous = items.get(id);
		const versions = previous?.versions ?? [];
		versions.push(post);

		if (previous && change.report) {
			previous.last_report = post;
			previous.version = post.id;

			if (change.report === 'verified') review.delete(id);
			continue;
		}

		items.set(id, {
			...change,
			id,
			latest: post,
			versions,
			version: post.id,
		});
		review.delete(id);

		if (change.item || change.kind === 'goal')
			for (const task of affected_tasks(items, change)) {
				review.set(task, post);
				items.get(task)!.version = post.id;
			}
	}

	return { items, review, base };
}

// During peer discovery another owner can append a task or report.
// Keep the original compare-and-swap for revisions or competing reports.
export function append_base(posts: RoomPost[], edit: PlanEdit) {
	const { base, change } = edit;
	let latest: string | undefined;

	for (let i = posts.length - 1; i >= 0; i--) {
		const { id, metadata } = posts[i];

		if (!metadata) continue;
		latest ??= id;

		if (id === base) return latest;

		if (metadata.kind !== 'task') return base;

		if (
			metadata.item &&
			(!metadata.report || metadata.item === change.item)
		)
			return base;
	}

	return base ?? latest;
}

export function plan_recipients(
	items: Map<string, PlanItem>,
	change: PlanChange,
	sender: string,
) {
	const previous = change.item ? items.get(change.item) : undefined;
	const recipients = new Set<string>();

	if (change.report) {
		if (change.notify) recipients.add(change.notify);
		else if (
			change.report !== 'progress' &&
			previous &&
			previous.latest.sender !== sender
		)
			recipients.add(previous.latest.sender);

		return recipients;
	}

	if (change.owner) recipients.add(change.owner);

	if (previous) {
		recipients.add(previous.latest.sender);

		if (previous.owner) recipients.add(previous.owner);
	}

	for (const id of affected_tasks(items, change)) {
		const owner = items.get(id)?.owner;

		if (owner) recipients.add(owner);
	}

	recipients.delete(sender);

	return recipients;
}

export function plan_rows(room: RoomRecord, posts: RoomPost[]) {
	const { items, review } = room_plan(posts);
	const sources = new Map(posts.map((post) => [post.id, post]));

	const members = new Map(
		room.members.map((member) => [member.id, '@' + member.alias]),
	);

	const owner = (id: string) =>
		members.get(id) ?? 'Former member ' + compact_id(id);

	return [...items.values()].map((item) => {
		const { id, latest, versions, kind } = item;

		const state =
			kind === 'question'
				? 'Open'
				: (item.last_report?.metadata?.report ?? kind);

		const reason = review.get(id);
		const status = reason ? 'Review' : state;

		const title = item.owner
			? status + ' │ ' + owner(item.owner)
			: status;

		const label = title + ': ' + latest.text.split('\n')[0];

		const history = versions.map((post) => {
			const source = post.reply_to && sources.get(post.reply_to);
			const change = post.metadata!;

			return [
				post_detail(room, post, []),
				change.owner && 'Owner: ' + owner(change.owner),
				change.notify && 'Notified: ' + owner(change.notify),
				change.based_on && 'Based on: ' + compact_id(change.based_on),
				...change.depends.map(
					(key) =>
						'Depends on: ' +
						compact_id(key) +
						' │ ' +
						items.get(key)?.latest.text,
				),
				source &&
					!source.metadata &&
					'Proposed by @' + source.author + ': ' + source.text,
			]
				.filter(Boolean)
				.join('\n');
		});

		if (reason)
			history.push('Review after: ' + post_text(room, reason));

		return { id, label, detail: history.reverse().join('\n\n') };
	});
}
