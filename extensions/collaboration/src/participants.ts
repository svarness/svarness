import type { ExtensionContext, MentionTarget } from 'svarness';
import { member_alias } from './identity.ts';
import {
	invite_prompt,
	member_detail,
	member_label,
	room_roster,
} from './room/view.ts';
import type {
	RoomHost,
	RoomMember,
	RoomParticipant,
	RoomRecord,
} from './types.ts';

export function create_room(host: RoomHost, name: string) {
	const self = host.self();
	host.retain(self);

	return host.store.create(name, {
		...self,
		kind: 'session',
		alias: host.coordinator,
	});
}

export type Directory = ReadonlyMap<string, RoomParticipant>;

export async function directory(host: RoomHost, signal: AbortSignal) {
	const peers = await host.peers(signal);
	signal.throwIfAborted();
	const live = new Map<string, RoomParticipant>();

	for (const peer of peers)
		live.set(peer.id, { ...peer, kind: 'session' });

	for (const agent of host.agents()) live.set(agent.id, agent);

	return live;
}

// Reachability can change without a write to the room database.
export function watch_directory(
	host: RoomHost,
	signal: AbortSignal,
	publish: (live?: Directory) => void,
) {
	let timer: ReturnType<typeof setTimeout> | undefined;
	let snapshot: string | undefined;

	async function refresh() {
		const live = await directory(host, signal).catch(() => undefined);

		if (signal.aborted) return;
		const next = live && JSON.stringify([...live.values()]);

		if (next !== snapshot) {
			snapshot = next;
			publish(live);
		}

		if (!signal.aborted) timer = setTimeout(poll, 1000);
	}

	function poll() {
		void refresh().catch((error) => {
			if (!signal.aborted) host.notify(String(error));
		});
	}

	signal.addEventListener('abort', () => clearTimeout(timer), {
		once: true,
	});
	poll();
}

export function invitation_choices(
	room: RoomRecord,
	live: ReadonlyMap<string, RoomParticipant>,
	everyone: string,
	alias?: string,
) {
	const choices: RoomMember[] = [];

	for (const { id, kind, name, workspace, owner } of live.values()) {
		if (room.members.some((member) => member.id === id)) continue;
		choices.push({
			id,
			kind,
			name,
			workspace,
			...(owner && { owner }),
			alias: member_alias(room.members, alias || name, everyone),
		});
	}

	return choices;
}

export async function edit_members(
	host: RoomHost,
	room: RoomRecord,
	action: 'invite' | 'remove',
	alias: string,
	ctx: ExtensionContext,
) {
	const adding = action === 'invite';
	const live = adding ? await directory(host, ctx.signal) : undefined;

	const choices = live
		? invitation_choices(room, live, host.everyone, alias)
		: room.members.filter(
				(m) => m.id !== room.coordinator && m.kind !== 'human',
			);

	if (!choices.length)
		return adding
			? 'No other live agents or sessions to invite.'
			: 'No invited members to remove.';
	const name = !adding && alias.replace(/^@/, '');

	const selected =
		name ||
		(await ctx.ui.panel(
			adding
				? invite_prompt(room, choices)
				: {
						kind: 'pick',
						title: 'Remove from ' + room.name,
						options: choices.map((item) => ({
							id: item.id,
							label: member_label(item),
						})),
					},
		));

	if (!selected || ctx.signal.aborted) return;

	const member = choices.find((item) =>
		name ? item.alias === name : item.id === selected,
	);

	if (!member) return `No removable @${name} in ${room.name}.`;

	if (live) {
		host.store.invite(room.id, member);

		return room_roster(
			{ ...room, members: [...room.members, member] },
			host.self().id,
			live,
			host.everyone,
		);
	}

	host.store.remove(room.id, member.id);

	return `Removed @${member.alias} from ${room.name}.`;
}

function room_targets(
	{ coordinator, everyone }: RoomHost,
	room: RoomRecord,
	command: string,
	only: boolean,
): MentionTarget[] {
	const rows: MentionTarget[] = [
		{ name: everyone, kind: 'Room', command, detail: room.name },
	];

	for (const member of room.members) {
		if (
			!only &&
			member.alias !== coordinator &&
			member.kind !== 'human'
		)
			continue;
		rows.push({
			name: member.alias,
			command,
			kind: 'Room',
			detail: member_detail(member, member.alias),
		});
	}

	return rows;
}

export async function participant_targets(
	host: RoomHost,
	command: string,
	only: boolean,
	signal: AbortSignal,
) {
	const self = host.self();
	const { current: room } = host.store.selection(self.id);
	const options = room ? room_targets(host, room, command, only) : [];

	if (only) return options;
	const active = host.lifetime();

	const members = await directory(
		host,
		AbortSignal.any([active, signal]),
	).catch(
		() => new Map(host.agents().map((agent) => [agent.id, agent])),
	);

	for (const member of members.values()) {
		options.push({
			name: member.name,
			kind: member.kind === 'session' ? 'Session' : 'Agent',
			detail: member_detail(member),
			send: (text) => host.deliver(member, text, active),
		});
	}

	return options;
}
