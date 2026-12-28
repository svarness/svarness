import type { MailOutcome, PeerLetter } from 'svarness';
import { human_member, room_sender } from './identity.ts';
import { directory } from './participants.ts';
import {
	append_base,
	plan_recipients,
	room_plan,
} from './plan/index.ts';
import { room_brief, share_answer } from './room/discussion.ts';
import { receive_listeners } from './room/listening.ts';
import { post_text, preview, room_message } from './room/view.ts';
import type {
	PlanChange,
	PlanEdit,
	PostOptions,
	RoomHost,
	RoomMember,
	RoomPost,
	RoomRecord,
} from './types.ts';

export const error_text = (cause: unknown) =>
	cause instanceof Error ? cause.message : String(cause);

function room_notice(
	host: RoomHost,
	room: RoomRecord,
	post: RoomPost,
	recipient: RoomMember,
) {
	const change = post.metadata;

	// Session members fetch the original; agents also get the task text.
	if (change?.report && recipient.kind === 'session')
		return `Room report: ${change.report}. Read room_plan with room ${room.id} and item ${change.item}. Report ID: ${post.id}. Review the result and follow up on blockers in the room.`;

	const item = change?.item ?? post.id;
	const notice: string[] = [];

	if (change?.kind === 'task' && !change.report) {
		// Queued tasks can be revised or reassigned before reconnect.
		const assigned =
			change.owner === recipient.id &&
			room_plan(host.store.history(room.id)).items.get(item)?.latest
				.id === post.id;

		const kind = assigned ? 'assignment' : 'task update';
		notice.push(`Room ${kind} from ${post.sender}.`);

		if (assigned)
			notice.push(
				'Use room_report for progress, blockers and results.',
			);

		if (recipient.kind === 'session') {
			notice.push(
				`Read room_plan with room ${room.id} and item ${item} for the current task and owner.`,
			);

			return notice.join(' ');
		}
	}

	const original =
		change?.item && host.store.lookup(host.self().id, change.item);

	return [
		...notice,
		post_text(room, post),
		change && `Room ID: ${room.id} │ Plan item: ${item}`,
		original && 'Original: ' + original.text,
	]
		.filter(Boolean)
		.join('\n');
}

function reply_hint(
	host: RoomHost,
	room: RoomRecord,
	post: RoomPost,
	member: string,
) {
	return [
		`Shared room message. Use room_history or room_reply with post ${post.id} to read or reply in this thread. To share a generated view, call create_view first, then supply its name in room_reply.view. session_send is private.`,
		room_brief(host, room, post, member),
	].join('\n');
}

function shared_notice(post: RoomPost) {
	return `Room post ${post.id}\nRead the message with room_history using this post ID.`;
}

// The wire text is only a lookup hint. The local store supplies identity and reply scope.
export function room_presentation(host: RoomHost, mail: PeerLetter) {
	const id = /^Room post ([^\s]+)\n/.exec(mail.text)?.[1];

	if (!id || mail.to !== host.self().id) return;
	const post = host.store.lookup(mail.to, id);

	if (
		!post ||
		post.metadata ||
		(post.via ?? post.sender) !== mail.from.id
	)
		return;

	const room = host.store
		.list(mail.to)
		.find((r) => r.id === post.room);

	if (!room || mail.text !== shared_notice(post)) return;

	if (
		!host.store
			.outcomes(id)
			.some((o) => o.recipient === mail.to && o.state === 'claimed')
	)
		return;
	const { sender, body } = room_message(room, post);

	return {
		sender,
		text: body,
		reply: reply_hint(host, room, post, mail.to),
	};
}

function request_reply(
	host: RoomHost,
	request: NonNullable<RoomHost['request']>,
	room: RoomRecord,
	post: RoomPost,
	{
		id,
		text,
		receipt,
	}: {
		id: string;
		text: string;
		receipt: (outcome: MailOutcome) => void;
	},
) {
	const { store } = host;
	const lifetime = host.lifetime();

	const current = () =>
		!lifetime.aborted &&
		store.lookup(id, post.id) &&
		store
			.outcomes(post.id)
			.some((outcome) => outcome.recipient === id);

	request(id, {
		display: room_message(room, post),
		input() {
			if (!current()) return;

			const room = store
				.list(id)
				.find((item) => item.id === post.room);

			if (!room) return;

			return [
				'Shared room request. Your final answer will be posted in this thread under your own name. Share only your answer, not private messages or worker conversations. Wait for any delegated research and summarize it yourself. Views you create with create_view in this answer are displayed in the room, including their data. Use only shareable data.',
				room_brief(host, room, post, id),
				'Use room_reply only for a separate reply or to notify another member.',
				text,
			].join('\n');
		},
		reply(answer, parts) {
			if (!current()) return;

			// An explicit reply or task report has already answered this request.
			if (
				store
					.history(post.room)
					.some((p) => p.sender === id && p.reply_to === post.id)
			)
				return;
			share_answer(host, post, id, answer.trim(), parts);
		},
		receipt(outcome) {
			if (lifetime.aborted) {
				store.settle(id, post.id, 'pending');

				return;
			}

			receipt(outcome);
		},
	});
}

async function deliver_post(
	host: RoomHost,
	room: RoomRecord,
	post: RoomPost,
	recipient: RoomMember,
	signal: AbortSignal,
) {
	const self = host.self();
	const { id, alias } = recipient;

	const body = room_notice(host, room, post, recipient);

	const remote =
		(post.via ?? post.sender) !== self.id &&
		(id === self.id || recipient.kind === 'agent');

	let text = remote
		? `Room delivery from ${post.sender}:\n${JSON.stringify(body)}`
		: body;

	if (!post.metadata && recipient.kind === 'session') {
		text =
			id === self.id
				? reply_hint(host, room, post, id) + '\n' + text
				: shared_notice(post);
	}

	const receipt = (outcome: MailOutcome) => {
		host.record(self.id, post, id, outcome);

		if (outcome === 'queued' && id === self.id) return;

		if (outcome === 'unconfirmed')
			host.store.settle(id, post.id, 'pending');
		else if (outcome === 'queued' || outcome === 'failed')
			host.store.settle(id, post.id, outcome);
		else host.store.settle(id, post.id, 'delivered');
	};

	try {
		if (recipient.kind === 'human') {
			host.notify(
				'#' + room.name + ' › @' + post.author + ': ' + preview(post),
			);
			receipt('inbox');

			return `@${alias}: notified`;
		}

		if (recipient.kind === 'agent' && host.request) {
			request_reply(host, host.request, room, post, {
				id,
				text,
				receipt,
			});

			return `@${alias}: sent`;
		}

		if (id === self.id)
			await host.deliver(
				recipient,
				text,
				signal,
				receipt,
				room_message(room, post),
			);
		else await host.deliver(recipient, text, signal, receipt);

		if (id !== self.id) receipt('queued');
	} catch (error) {
		receipt('failed');

		return `@${alias}: ${error_text(error)}`;
	}

	return `@${alias}: sent`;
}

export function publish_plan(
	host: RoomHost,
	room: RoomRecord,
	plan: ReturnType<typeof room_plan>,
	{
		change,
		text,
		reply_to,
		role,
	}: {
		change: PlanChange;
		text: string;
		reply_to?: string;
		role?: RoomPost['role'];
	},
	signal: AbortSignal,
) {
	const recipients = plan_recipients(
		plan.items,
		change,
		room_sender(room, host.self().id, role),
	);

	return publish_room(
		host,
		room,
		{ base: plan.base, change, recipients },
		text,
		signal,
		{ reply_to, role },
	);
}

export async function send_room(
	host: RoomHost,
	room: RoomRecord,
	address: { alias: string },
	body: string,
	signal: AbortSignal,
	options?: PostOptions,
) {
	if (!body) return `Use /room @${address.alias} <message>.`;

	if (
		address.alias !== host.everyone &&
		!room.members.some((member) => member.alias === address.alias)
	)
		return `No @${address.alias} in ${room.name}. Use /room members.`;

	return (
		await publish_room(host, room, address, body, signal, options)
	).delivery;
}

async function publish_room(
	host: RoomHost,
	room: RoomRecord,
	address:
		| { alias: string }
		| (PlanEdit & { recipients: ReadonlySet<string> }),
	body: string,
	signal: AbortSignal,
	options?: PostOptions,
) {
	const plan = 'change' in address ? address : undefined;

	const alias =
		'alias' in address ? address.alias : address.change.kind;

	const self = host.self();
	const role = options?.role ?? 'user';
	const human = human_member(room);
	const sender = room_sender(room, self.id, role);

	const recipients = room.members.filter((member) => {
		if (plan) return plan.recipients.has(member.id);

		if (alias !== host.everyone) return member.alias === alias;

		return member.id !== sender;
	});

	const child = 'kind' in self && self.kind === 'agent';
	const online = new Set([self.id]);

	if (human) online.add(human.id);

	if (recipients.some((member) => !online.has(member.id))) {
		const live = await directory(host, signal);

		// A peer socket identifies its owning session, not the child. Use
		// the shared inbox for child-to-session delivery to retain authorship.
		for (const member of live.values()) {
			if (child && member.kind === 'session') continue;
			online.add(member.id);
		}
	}

	if (
		plan?.change.kind === 'task' &&
		(!plan.change.item || plan.change.report)
	)
		plan.base = append_base(host.store.history(room.id), plan);

	signal.throwIfAborted();

	const post = host.store.post(
		room.id,
		self.id,
		alias,
		body,
		recipients.map((member) => member.id),
		{
			...options,
			role,
			online,
			update: plan,
			// Explicit notices to a human and routine progress stay quiet. A
			// report can opt into work awareness by sharing affected paths.
			read_along: plan
				? plan.change.report !== 'progress' ||
					!!plan.change.shared?.includes('files')
				: recipients.some((m) => m.kind !== 'human'),
		},
	);

	const results = await Promise.all(
		recipients.map(async (member) => {
			if (online.has(member.id))
				return deliver_post(host, room, post, member, signal);

			return child
				? `@${member.alias}: queued`
				: `@${member.alias}: queued for reconnect`;
		}),
	);

	return { post, delivery: results.join('\n') };
}

export function local_members(host: RoomHost) {
	const local =
		host.local_ids?.() ?? host.agents().map((agent) => agent.id);

	return [host.self().id, ...local];
}

export async function receive_pending(
	host: RoomHost,
	members = local_members(host),
) {
	const signal = host.lifetime();
	const { store } = host;

	for (const id of members) {
		const pending = store.pending(id);

		if (!pending.length) continue;
		const rooms = store.list(id);

		for (const post of pending) {
			const room = rooms.find((item) => item.id === post.room);

			const recipient = room?.members.find(
				(member) => member.id === id,
			);

			if (signal.aborted) return;

			if (!room || !recipient || !store.claim(id, post.id)) continue;
			await deliver_post(host, room, post, recipient, signal);
		}
	}

	if (!signal.aborted) await receive_listeners(host, members);
}
