import type { ExtensionTool, ExtensionToolArguments } from 'svarness';
import { error_text, publish_plan, send_room } from '../delivery.ts';
import { recruitment_definitions } from '../recruitment.ts';
import { report_fields, shared_report } from '../report.ts';
import {
	discussion,
	room_members,
	share_answer,
} from '../room/discussion.ts';
import { threads } from '../room/feed.ts';
import {
	field,
	member_room,
	required_text,
	room_parameter,
	room_tool,
	text_field,
	type RoomToolDefinition,
} from '../room/tool.ts';
import {
	report_kinds,
	type PlanChange,
	type ReplyParts,
	type RoomHost,
	type RoomRecord,
} from '../types.ts';
import type { ActivityReference } from '../worker-activity.ts';
import {
	decision_change,
	goal_change,
	question_change,
} from './change.ts';
import { room_plan } from './index.ts';

function inspect_plan(
	host: RoomHost,
	room: RoomRecord,
	item?: string,
	reference?: ActivityReference,
) {
	const posts = host.store.history(room.id);
	const { items, review } = room_plan(posts);
	const caller = host.self().id;

	const info = {
		room: room.id,
		name: room.name,
		caller,
		context: discussion(
			posts,
			host.store.room_outcomes(room.id),
			caller,
		),
		coordinator: room.coordinator,
		listening: !!room.listening,
		members: room_members(room),
	};

	if (item !== undefined) {
		const found = items.get(item);

		if (!found) throw new Error('Unknown plan item in this room.');
		const ids = new Set(found.versions.map((post) => post.id));

		for (const post of found.versions)
			if (post.reply_to) ids.add(post.reply_to);

		const history = posts.filter((post) => {
			if (ids.has(post.id)) return true;

			if (post.metadata || !post.reply_to || !ids.has(post.reply_to))
				return false;
			ids.add(post.id);

			return true;
		});

		return {
			...info,
			item,
			kind: found.kind,
			owner: found.owner,
			current: found.latest.id,
			version: found.version,
			activity_ref: reference?.(host, found),
			history,
			review: review.get(item),
		};
	}

	return {
		...info,
		items: [...items.values()].map(
			({
				id,
				kind,
				owner,
				depends,
				latest,
				version,
				last_report,
			}) => ({
				id,
				kind,
				owner,
				depends,
				text: latest.text,
				version,
				last_report,
				author: latest.sender,
				review: review.get(id),
			}),
		),
	};
}

function read_room_plan(
	host: RoomHost,
	session: string,
	args: ExtensionToolArguments<typeof room_plan_parameters>,
	_signal: AbortSignal,
	reference?: ActivityReference,
) {
	if (args.room === undefined && args.item === undefined) {
		const { current, rooms } = host.store.selection(session);

		return {
			caller: session,
			selected: current?.id,
			rooms: rooms.map(({ id, name, coordinator }) => ({
				id,
				name,
				coordinator,
			})),
		};
	}

	const room = member_room(host, session, args.room);

	return inspect_plan(host, room, args.item, reference);
}

function member_id(room: RoomRecord, value: string | undefined) {
	const member = room.members.find((m) => m.id === value);

	if (!member)
		throw new Error('Use the current member ID from room_plan.');

	return member.id;
}

async function update_plan(
	host: RoomHost,
	session: string,
	args: ExtensionToolArguments<typeof room_update_parameters>,
	signal: AbortSignal,
) {
	const room = member_room(host, session, args.room);
	const plan = room_plan(host.store.history(room.id));
	const text = args.text.trim();
	let change: PlanChange;

	switch (args.kind) {
		case 'goal':
			change = goal_change(plan.items);
			break;
		case 'question':
			change = question_change(member_id(room, args.owner));
			break;
		case 'decision':
			change = decision_change(
				plan.items.get(required_text(args.item, 'item ID')),
			);
			break;
	}

	const previous = change.item
		? plan.items.get(change.item)
		: undefined;

	if (args.item !== change.item || args.version !== previous?.version)
		throw new Error(
			'Check the current item and version in room_plan.',
		);

	const { post, delivery } = await publish_plan(
		host,
		room,
		plan,
		{
			change,
			text,
			reply_to: previous?.latest.id,
			role: 'assistant',
		},
		signal,
	);

	return {
		item: change.item ?? post.id,
		version: post.id,
		owner: change.owner,
		delivery: delivery || 'Saved without notification',
	};
}

async function assign_task(
	host: RoomHost,
	session: string,
	args: ExtensionToolArguments<typeof room_assign_parameters>,
	signal: AbortSignal,
) {
	const room = member_room(host, session, args.room);
	const plan = room_plan(host.store.history(room.id));
	const owner = member_id(room, args.owner);
	const text = args.task.trim();
	const depends = args.depends ?? [];

	if (
		!depends.every((key) => {
			const item = plan.items.get(key);

			return item && item.kind !== 'goal';
		})
	)
		throw new Error(
			'Use task, question or decision IDs from this room as dependencies.',
		);

	const change: PlanChange = {
		kind: 'task',
		owner,
		depends: [...new Set<string>(depends)],
	};

	const { post, delivery } = await publish_plan(
		host,
		room,
		plan,
		{ change, text, role: 'assistant' },
		signal,
	);

	return {
		task: post.id,
		version: post.id,
		owner,
		delivery: delivery || 'Assigned to yourself',
	};
}

async function report_task(
	host: RoomHost,
	session: string,
	args: ExtensionToolArguments<typeof room_report_parameters>,
	signal: AbortSignal,
) {
	const room = member_room(host, session, args.room);
	const plan = room_plan(host.store.history(room.id));
	const task = plan.items.get(args.task.trim());

	if (task?.kind !== 'task')
		throw new Error('Choose a task in this room.');

	if (task.owner !== session)
		throw new Error(
			'Only the assigned owner can report against this task.',
		);

	if (task.version !== args.version)
		throw new Error(
			'Task or dependencies changed. Read room_plan again.',
		);
	const report = args.status;
	const { text, shared } = shared_report(args, report);

	const change: PlanChange = {
		kind: 'task',
		item: task.id,
		owner: session,
		depends: task.depends,
		report,
		based_on: task.version,
		shared,
	};

	if (args.notify !== undefined)
		change.notify = member_id(room, args.notify);

	const { post, delivery } = await publish_plan(
		host,
		room,
		plan,
		{ change, text, reply_to: task.latest.id, role: 'assistant' },
		signal,
	);

	return {
		task: task.id,
		version: post.id,
		status: report,
		delivery: delivery || 'Saved without notification',
	};
}

const room_plan_parameters = {
	type: 'object',
	properties: {
		room: room_parameter,
		item: field('Plan item ID within that room.'),
	},
} as const;

const room_assign_parameters = {
	type: 'object',
	properties: {
		room: room_parameter,
		owner: field('Full member ID from room_plan.'),
		task: text_field(
			'Self-contained task and expected result. Visible to room members.',
		),
		depends: {
			type: 'array',
			items: { type: 'string' },
			description:
				'Task, question or decision IDs this task depends on.',
		},
	},
	required: ['room', 'owner', 'task'],
} as const;

const room_report_parameters = {
	type: 'object',
	properties: {
		room: room_parameter,
		task: field('Task ID from room_plan.'),
		version: field('Current task version from room_plan.'),
		status: { type: 'string', enum: report_kinds },
		summary: text_field('Finding or blocker and next step.'),
		evidence: text_field('Checks or sources; required for verified.'),
		...report_fields,
		notify: field(
			'Optional member ID for a directed request or handoff.',
		),
	},
	required: ['room', 'task', 'version', 'status', 'summary'],
} as const;

const room_update_parameters = {
	type: 'object',
	properties: {
		room: room_parameter,
		kind: {
			type: 'string',
			enum: ['goal', 'question', 'decision'],
		},
		text: text_field(
			'Goal, question or decision text shared with the room.',
		),
		owner: field('Member ID required when opening a question.'),
		item: field(
			'Existing goal, question or decision ID. Omit for new goals and questions.',
		),
		version: field(
			'Current item version from room_plan, required with item.',
		),
	},
	required: ['room', 'kind', 'text'],
} as const;

const plan_definitions: RoomToolDefinition[] = [
	{
		name: 'room_plan',
		description:
			'List your rooms, or supply a room ID for recent discussion, its shared plan, owners, dependencies and changes requiring review. Add an item ID for history and proposals. On your own task, optionally pass the returned activity_ref to agent_spawn to share only worker start and outcome in this thread.',
		parameters: room_plan_parameters,
		checked: true,
		run: read_room_plan,
	},
	{
		name: 'room_assign',
		description:
			'Assign a new shared task to a room member. Notifies that owner, or queues it for reconnect. Read room_plan first; dependencies record what changes require review, not execution order.',
		parameters: room_assign_parameters,
		checked: true,
		run: assign_task,
	},
	{
		name: 'room_report',
		description:
			'Share a consolidated report for your assigned task. Blocked, handoff and verified reports return to the assigner. Progress is quiet unless sharing files with listeners. Set notify to direct a report to a specific member. A verified report clears review. Do not copy private worker messages.',
		parameters: room_report_parameters,
		checked: true,
		run: report_task,
	},
	{
		name: 'room_update',
		description:
			'Set the shared goal, open an owned question, or resolve a question or revise a decision. Read room_plan first. Changes notify affected members and flag dependent tasks for review.',
		parameters: room_update_parameters,
		checked: true,
		run: update_plan,
	},
	...recruitment_definitions,
	room_tool({
		name: 'room_history',
		description:
			'Read shared posts in time order by room ID, or the whole thread containing a post ID. Use room_reply with a post ID to respond in the room. Reading does not mark messages read or notify anyone.',
		parameters: {
			type: 'object',
			properties: {
				room: room_parameter,
				post: text_field(
					'Full post ID from a room message or room_history.',
				),
			},
		} as const,
		checked: true,
		run(host, session, { room, post }) {
			if (post !== undefined) {
				const parent = host.store.lookup(session, post);

				if (!parent || (room !== undefined && parent.room !== room))
					throw new Error('Room post unavailable.');

				const posts = threads(host.store.history(parent.room)).find(
					(thread) => thread.some((entry) => entry.id === post),
				);

				return { room: parent.room, posts };
			}

			if (!room) throw new Error('Provide a room ID or a post ID.');
			const current = member_room(host, session, room);

			return { room, posts: host.store.history(current.id) };
		},
	}),
	room_tool({
		name: 'room_reply',
		description:
			'Reply in a shared thread. Visible to all members. An answer to a teammate’s directed request returns to them automatically. Set notify to request input from a member. Attach a create_view result by its exact name with view. A room-addressed agent’s final answer already includes its views.',
		parameters: {
			type: 'object',
			properties: {
				post: text_field('Full post ID from the room message.'),
				view: text_field(
					'Exact name of a create_view result from this turn. Shares its template and JSON data alongside text.',
				),
				notify: field(
					'Optional member ID from room_plan. A human receives a terminal notice, not a model request.',
				),
				text: text_field(
					'Reply to share with everyone in this room.',
				),
			},
			required: ['post', 'text'],
		} as const,
		checked: true,
		run(host, session, args, signal) {
			const parent = host.store.lookup(session, args.post);

			if (!parent) throw new Error('Room post unavailable.');
			let parts: ReplyParts | undefined;

			if (args.view !== undefined) {
				const view = host
					.parts?.(session)
					?.findLast(
						(part) =>
							part.type === 'view' && part.name === args.view?.trim(),
					);

				if (!view)
					throw new Error(
						'No matching view in this reply. Call create_view first.',
					);
				parts = [
					{ type: 'markdown', content: args.text.trim() },
					view,
				];
			}

			const options = {
				reply_to: parent.id,
				parts,
				role: 'assistant',
			} as const;

			if (args.notify !== undefined) {
				const room = member_room(host, session, parent.room);
				const member = room.members.find((m) => m.id === args.notify);

				if (!member)
					throw new Error('Use a current member ID from room_plan.');

				return send_room(
					host,
					room,
					{ alias: member.alias },
					args.text.trim(),
					signal,
					options,
				);
			}

			const reply = share_answer(
				host,
				parent,
				session,
				args.text.trim(),
				parts,
			);

			return {
				room: parent.room,
				post: reply.id,
				reply_to: parent.id,
			};
		},
	}),
];

export const plan_tool_names = plan_definitions.map(
	(tool) => tool.name,
);

const room_group = {
	name: 'rooms',
	summary:
		'Shared rooms with other sessions and agents: room_plan, room_history, room_reply, room_assign, room_report, room_update, room_create, room_invite. Use them when a message names a room or the user asks to coordinate.',
};

function bind_tools(
	definitions: RoomToolDefinition[],
	resolve: () => RoomHost,
	reference?: ActivityReference,
	lifetime?: AbortSignal,
): ExtensionTool[] {
	return definitions.map(({ run, ...tool }) => ({
		...tool,
		inherit: false,
		codemode: 'only',
		group: room_group,
		async run(args, signal) {
			lifetime?.throwIfAborted();
			let active = signal;

			try {
				const host = resolve();
				active = AbortSignal.any([signal, host.lifetime()]);
				active.throwIfAborted();

				const result = await run(
					host,
					host.self().id,
					args,
					active,
					reference,
				);

				return { text: JSON.stringify(result) };
			} catch (error) {
				active.throwIfAborted();

				return { text: error_text(error), is_error: true };
			}
		},
	}));
}

export function plan_tools(
	host: RoomHost,
	reference?: ActivityReference,
): ExtensionTool[] {
	const session = host.self().id;
	const lifetime = host.lifetime();

	if (lifetime.aborted) return [];

	return bind_tools(
		plan_definitions,
		() => {
			if (host.self().id !== session)
				throw new Error('Session changed.');

			return host;
		},
		reference,
		lifetime,
	);
}

// Children exist before invitation. Resolve their own membership at call time,
// never from the parent's active room or a model-supplied caller ID.
export function participant_tools(
	current: () => RoomHost | undefined,
	identity: () => string | undefined,
) {
	return bind_tools(
		plan_definitions.filter((tool) => tool.name !== 'room_create'),
		() => {
			const host = current();
			const id = identity();

			if (!host || !id || host.lifetime().aborted)
				throw new Error('Agent unavailable.');

			const member = host.store
				.list(id)
				.flatMap((room) => room.members)
				.find((m) => m.id === id && m.kind === 'agent');

			if (!member)
				throw new Error('This agent has not joined a room.');

			return {
				...host,
				self: () => member,
				agents: () => host.agents(id),
			};
		},
	);
}
