import {
	create_room,
	directory,
	invitation_choices,
} from './participants.ts';
import {
	field,
	member_room,
	room_parameter,
	room_tool,
	text_field,
	type RoomToolDefinition,
} from './room/tool.ts';

const room_create_parameters = {
	type: 'object',
	properties: { name: text_field('Room name.') },
	required: ['name'],
} as const;

const room_invite_parameters = {
	type: 'object',
	properties: {
		room: room_parameter,
		member: field('Full candidate ID from room_invite.'),
		responsibility: text_field(
			'Optional shared area of work for this member, used when reading along.',
		),
		alias: text_field(
			'Optional room alias. Conflicts get a number suffix.',
		),
	},
	required: ['room'],
} as const;

export const recruitment_definitions: RoomToolDefinition[] = [
	room_tool({
		name: 'room_create',
		description:
			'Create a shared room or return the one you coordinate with that name. Keeps your current room selected. Use the returned room ID with room_invite and room_plan.',
		parameters: room_create_parameters,
		checked: true,
		run(host, session, args) {
			const name = args.name.trim();
			const { store } = host;

			const existing = store
				.list(session)
				.find(
					(room) =>
						room.name === name && room.coordinator === session,
				);

			const selected = store.active(session);
			const room = existing ?? create_room(host, name);

			// Store creation selects the new room for the slash command.
			if (!existing) store.select(session, selected);

			return {
				room: room.id,
				name,
				coordinator: room.coordinator,
				created: !existing,
			};
		},
	}),
	room_tool({
		name: 'room_invite',
		description:
			'List live sessions and local agents not already in the room. Supply a full member ID to share room history and future posts without waking them. Names may repeat. This does not start a session or agent.',
		parameters: room_invite_parameters,
		checked: true,
		async run(host, session, args, signal) {
			member_room(host, session, args.room);
			const alias = args.alias?.trim();
			const live = await directory(host, signal);
			signal.throwIfAborted();

			if (host.self().id !== session)
				throw new Error('Session changed.');
			// Membership and aliases may have changed during discovery.
			const room = member_room(host, session, args.room);

			const choices = invitation_choices(
				room,
				live,
				host.everyone,
				alias,
			);

			if (args.member === undefined)
				return {
					room: room.id,
					candidates: choices.map(
						({ id, kind, name, workspace }) => ({
							id,
							kind,
							name,
							workspace,
						}),
					),
				};
			const member = choices.find(({ id }) => id === args.member);

			if (!member)
				throw new Error(
					'Use a live candidate ID. List room_invite again.',
				);

			if (args.responsibility)
				member.responsibility = args.responsibility.trim();
			host.store.invite(room.id, member);

			return {
				room: room.id,
				member: member.id,
				kind: member.kind,
				alias: member.alias,
			};
		},
	}),
];
