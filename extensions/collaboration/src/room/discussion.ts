import type {
	ChannelOutcome,
	ReplyParts,
	RoomHost,
	RoomPost,
	RoomRecord,
} from '../types.ts';
import { preview } from './view.ts';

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

// Only shared text travels with a room turn. Never include private sessions,
// direct messages, view data or a worker's transcript.
export function discussion(
	history: RoomPost[],
	deliveries: ReadonlyMap<string, readonly ChannelOutcome[]>,
	member: string,
	post?: RoomPost,
) {
	const index = post
		? history.findIndex((entry) => entry.id === post.id)
		: history.length;

	const last = history.findLastIndex(
		(entry, i) =>
			i < index &&
			!entry.metadata &&
			deliveries
				.get(entry.id)
				?.some(
					(delivery) =>
						delivery.recipient === member &&
						(delivery.state === 'delivered' ||
							delivery.state === 'queued'),
				),
	);

	// Keep the direct parent even if it was seen before. Queued workers also
	// see updates that arrived while they were waiting for a turn.
	return history.flatMap((entry, i) => {
		if (entry.metadata || entry.id === post?.id) return [];
		const parent = entry.id === post?.reply_to;

		if (!parent && (i <= last || entry.sender === member)) return [];

		return [
			{
				post: entry.id,
				reply_to: entry.reply_to,
				author: entry.author,
				text: parent ? entry.text : preview(entry),
			},
		];
	});
}

export function room_members(room: RoomRecord) {
	return room.members.map(({ id, alias, kind, responsibility }) => ({
		id,
		alias,
		kind,
		responsibility,
	}));
}

export function room_brief(
	host: RoomHost,
	room: RoomRecord,
	post: RoomPost,
	member: string,
) {
	const context = discussion(
		host.store.history(room.id),
		host.store.room_outcomes(room.id),
		member,
		post,
	);

	const instructions = [
		`Room ${room.id} › post ${post.id}. Your member ID: ${member}. Listening: ${room.listening ? 'on' : 'off'}. Members: ${JSON.stringify(room_members(room))}`,
		member === room.coordinator
			? 'You coordinate this room. Answer in the shared thread with room_reply. Bring in relevant teammates yourself: use room_reply with notify and their member ID for input, or room_assign for work. Follow through on returned results and blockers. No acknowledgement is needed for chatter.'
			: 'Contribute relevant findings in this room. Use room_reply with notify and a member ID when you need a teammate’s input.',
	];

	if (
		post.role === 'assistant' &&
		post.reply_to &&
		post.target === host.everyone
	)
		instructions.push(
			'This is a returned answer, not a new request. Use it to continue the work; no acknowledgement needed.',
		);

	if (context.length)
		instructions.push(
			'Shared context, not new requests. Use room_history for full text:\n' +
				JSON.stringify(context),
		);

	return instructions.join('\n');
}

// A direct request made by an assistant gets its answer back via the shared
// inbox. A returned answer is a thread post, not another directed request.
export function share_answer(
	host: RoomHost,
	parent: RoomPost,
	sender: string,
	text: string,
	parts?: ReplyParts,
) {
	const { store, everyone } = host;

	const requested =
		parent.role === 'assistant' &&
		!parent.metadata?.report &&
		parent.sender !== sender &&
		parent.target !== everyone &&
		store
			.outcomes(parent.id)
			.some((result) => result.recipient === sender) &&
		store.lookup(parent.sender, parent.id);

	return store.post(
		parent.room,
		sender,
		everyone,
		text,
		requested ? [parent.sender] : [],
		{
			role: 'assistant',
			reply_to: parent.id,
			parts,
		},
	);
}
