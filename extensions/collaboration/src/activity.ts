import type { PlanItem, room_plan } from './plan/index.ts';
import type {
	ChannelOutcome,
	RoomMember,
	RoomParticipant,
	RoomPost,
	RoomRecord,
} from './types.ts';

export type MemberActivity = Pick<
	RoomMember,
	'id' | 'alias' | 'kind'
> & {
	presence: 'online' | 'disconnected' | 'unknown';
	agent_status?: string;
};

export type TaskActivity = {
	task: PlanItem;
	owner?: RoomMember;
	status: 'assigned' | 'review' | NonNullable<PlanItem['report']>;
	delivery?: ChannelOutcome['state'];
	review?: RoomPost;
	decisions: PlanItem[];
};

function linked_decisions(
	task: PlanItem,
	items: Map<string, PlanItem>,
) {
	const decisions: PlanItem[] = [];
	const dependencies = new Set(task.depends);

	for (const id of dependencies) {
		const item = items.get(id);

		if (item?.latest.room !== task.latest.room) continue;

		if (item.kind === 'decision') decisions.push(item);
		else if (item.kind === 'task')
			for (const dependency of item.depends)
				dependencies.add(dependency);
	}

	return decisions;
}

// Keep the plan's version and report together: a later decision can put
// verified work back in review without erasing the original evidence.
export function task_activity(
	room: RoomRecord,
	{ items, review }: ReturnType<typeof room_plan>,
	outcomes?: ReadonlyMap<string, readonly ChannelOutcome[]>,
) {
	const members = new Map(
		room.members.map((member) => [member.id, member]),
	);

	const tasks = new Map<string, TaskActivity>();

	for (const task of items.values()) {
		if (task.kind !== 'task' || task.latest.room !== room.id)
			continue;

		const reason = review.get(task.id);
		const owner = task.owner ? members.get(task.owner) : undefined;
		// A report's delivery is to its reader, not to the task owner.
		const notice = reason ?? task.latest;

		const delivery = outcomes
			?.get(notice.id)
			?.find((o) => o.recipient === owner?.id);

		tasks.set(task.id, {
			task,
			owner,
			status: reason
				? 'review'
				: (task.last_report?.metadata?.report ?? 'assigned'),
			delivery: delivery?.state,
			review: reason,
			decisions: linked_decisions(task, items),
		});
	}

	return tasks;
}

// Presence describes this viewer's directory, not work on a room task.
export function room_activity(
	room: RoomRecord,
	self: string,
	live?: ReadonlyMap<string, RoomParticipant>,
): MemberActivity[] {
	return room.members.map(({ id, alias, kind, owner }) => {
		const participant = live?.get(id);
		// Peer discovery lists sessions, but only our own team lists agents.
		const local_agent = kind === 'agent' && owner === self;
		let presence: MemberActivity['presence'] = 'unknown';

		if (kind === 'human' || id === self || participant)
			presence = 'online';
		else if (live && (kind === 'session' || local_agent))
			presence = 'disconnected';

		return {
			id,
			alias,
			kind,
			presence,
			agent_status: local_agent ? participant?.status : undefined,
		};
	});
}
