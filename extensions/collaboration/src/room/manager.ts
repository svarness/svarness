import type { ExtensionContext, ExtensionMessage } from 'svarness';
import { send_room } from '../delivery.ts';
import {
	create_room,
	directory,
	edit_members,
} from '../participants.ts';
import { plan_command } from '../plan/editor.ts';
import type { RoomHost, RoomRecord, RoomWatch } from '../types.ts';
import { open_workspace } from '../workspace.ts';
import {
	message_option,
	room_actions,
	room_menu,
	room_name_prompt,
	room_option,
	room_roster,
} from './view.ts';

export function post_quiet(
	host: RoomHost,
	room: RoomRecord,
	body: string,
) {
	// A room-wide post with no recipients is visible but never enqueued.
	host.store.post(room.id, host.self().id, host.everyone, body, [], {
		role: 'user',
	});

	return `Posted to ${room.name}. Nobody was notified.`;
}

async function post_update(
	host: RoomHost,
	room: RoomRecord,
	text: string,
	{ ui, signal }: ExtensionContext,
) {
	const self = host.self().id;
	const lifetime = host.lifetime();

	const body =
		text ||
		(
			await ui.panel({
				kind: 'input',
				title: `Post to ${room.name} (no notification)`,
				placeholder:
					'Shared with room members. Mentions here are plain text.',
			})
		)?.trim();

	if (!body || signal.aborted || lifetime.aborted) return;

	if (host.self().id !== self || host.store.active(self) !== room.id)
		return 'Room changed. Open the room and post again.';

	return post_quiet(host, room, body);
}

function room_request(input: string) {
	const [action] = input.split(/\s+/, 1);

	if (!input || input === 'list') return { action: 'list', rest: '' };

	if (
		action.startsWith('@') ||
		room_actions.some((item) => item.id === action)
	)
		return { action, rest: input.slice(action.length).trim() };

	return { action: 'create', rest: input };
}

export async function share_view(
	host: RoomHost,
	room: RoomRecord,
	messages: readonly ExtensionMessage[],
	{ ui, signal }: ExtensionContext,
) {
	const self = host.self().id;

	const choices = messages
		.flatMap(({ parts }, index) =>
			(parts ?? []).flatMap((part, i) =>
				part.type === 'view' && !part.error
					? [
							{
								id: index + ':' + i,
								label: part.name,
								description: 'Message ' + (index + 1),
								part,
							},
						]
					: [],
			),
		)
		.reverse();

	if (!choices.length) return 'No generated views in this session.';

	const selected = await ui.panel({
		kind: 'pick',
		title: 'Share a view in #' + room.name,
		text: 'Shares the selected view and its JSON data, including fields not shown. No notification.',
		options: choices.map(({ id, label, description }) => ({
			id,
			label,
			description,
		})),
	});

	const view = choices.find((item) => item.id === selected)?.part;

	if (!view || signal.aborted) return;

	if (host.self().id !== self || host.store.active(self) !== room.id)
		return 'Room changed. Open the room and share again.';
	host.store.post(room.id, self, host.everyone, view.name, [], {
		role: 'user',
		parts: [view],
	});

	return 'Shared ' + view.name + ' in #' + room.name;
}

async function reply(
	host: RoomHost,
	room: RoomRecord,
	rest: string,
	{ ui, signal }: ExtensionContext,
) {
	const posts = host.store.history(room.id);

	if (!posts.length) return `No messages in ${room.name}.`;

	const selected = await ui.panel({
		kind: 'pick',
		title: `Reply: ${room.name}`,
		options: posts.reverse().map(message_option),
	});

	if (!selected || signal.aborted) return;
	const post = host.store.lookup(host.self().id, selected);

	if (!post) return 'This room message is no longer available.';

	const author = room.members.find(
		(member) => member.id === post.sender,
	);

	if (!author) return `@${post.author} is no longer in this room.`;

	const body =
		rest ||
		(await ui.panel({
			kind: 'input',
			title: `Reply in ${room.name}: notify @${author.alias}`,
			text: post.text,
		}));

	if (body && !signal.aborted)
		return send_room(
			host,
			room,
			{ alias: author.alias },
			body,
			signal,
			{ reply_to: post.id },
		);
}

async function select_room(
	host: RoomHost,
	rooms: RoomRecord[],
	name: string,
	ctx: ExtensionContext,
) {
	const self = host.self();
	const matches = rooms.filter((room) => room.name === name);
	let room: RoomRecord | undefined = matches[0];

	if (matches.length > 1) {
		const selected = await ctx.ui.panel({
			kind: 'pick',
			title: `Choose ${name}`,
			options: matches.map((item) => room_option(item)),
		});

		room = matches.find((item) => item.id === selected);

		if (!room || ctx.signal.aborted) return;
	}

	if (!room) return create_room(host, name);
	host.store.select(self.id, room.id);

	return room;
}

function close_room(
	host: RoomHost,
	current: RoomRecord,
	action: 'leave' | 'delete',
	name: string,
) {
	if (name && name !== current.name)
		return `Active room: ${current.name}. Use /room to switch rooms.`;

	if (action === 'leave') {
		host.store.select(host.self().id, undefined);

		return `Left ${current.name}. Reopen it with /room.`;
	}

	host.store.delete(current.id);

	return `Deleted room ${current.name}.`;
}

export async function manage_rooms(
	host: RoomHost,
	args: string,
	ctx: ExtensionContext,
	watch: RoomWatch,
) {
	const { ui, signal } = ctx;
	const { store } = host;
	const self = host.self();
	const { rooms, current } = store.selection(self.id);
	let { action, rest } = room_request(args.trim());

	const open = () => open_workspace(host, watch, ctx);

	if (!args.trim()) return open();

	const show = async (room: RoomRecord) =>
		room_roster(
			room,
			self.id,
			await directory(host, signal),
			host.everyone,
		);

	if (action === 'list') {
		const picked = await ui.panel(room_menu(rooms, current));

		if (!picked || signal.aborted) return;
		const selected = rooms.find((item) => item.id === picked);

		if (selected) {
			store.select(self.id, selected.id);

			return open();
		}

		({ action, rest } = room_request(picked));
	}

	if (
		!rest &&
		(action === 'create' || (action === 'rename' && current))
	) {
		const name = (
			await ui.panel(
				room_name_prompt(action === 'rename' ? current : undefined),
			)
		)?.trim();

		if (!name || signal.aborted) return;
		rest = name;
	}

	if (action === 'create') {
		const selected = await select_room(host, rooms, rest, ctx);

		if (!selected || signal.aborted) return;

		return open();
	}

	if (!current) return 'Open a room with /room first.';

	if (action === 'listen') {
		const mode =
			rest ||
			(await ui.panel({
				kind: 'pick',
				title:
					'Listening › ' +
					current.name +
					(current.listening ? ': on' : ': off'),
				text: 'Other members can read along and contribute. Listening can start paid model turns.',
				options: [
					{ id: 'on', label: 'On: read along' },
					{ id: 'off', label: 'Off: addressed turns only' },
				],
			}));

		if (!mode || signal.aborted) return;

		if (mode !== 'on' && mode !== 'off')
			return 'Use /room listen on or /room listen off.';

		if (store.active(self.id) !== current.id)
			return 'Room changed. Open the room and try again.';
		store.listen(current.id, mode === 'on');

		return 'Listening ' + mode + ' in #' + current.name;
	}

	if (action === 'responsibility') {
		const members = current.members.filter((m) => m.kind !== 'human');
		const [alias, ...words] = rest.split(/\s+/);

		const id = alias
			? members.find((m) => m.alias === alias.replace(/^@/, ''))?.id
			: await ui.panel({
					kind: 'pick',
					title: 'Member responsibility: ' + current.name,
					options: members.map((m) => ({
						id: m.id,
						label: '@' + m.alias,
						description: m.responsibility,
					})),
				});

		if (signal.aborted || (!alias && !id)) return;
		const member = members.find((m) => m.id === id);

		if (!member)
			return 'Choose a session or agent from /room members.';

		const value = words.length
			? words.join(' ')
			: await ui.panel({
					kind: 'input',
					title: 'Shared responsibility: @' + member.alias,
					value: member.responsibility,
					allow_empty: true,
					placeholder: 'Blank clears the responsibility',
				});

		if (value === undefined || signal.aborted) return;

		if (store.active(self.id) !== current.id)
			return 'Room changed. Open the room and try again.';
		store.responsibility(current.id, member.id, value.trim());

		return (
			(value.trim() ? 'Set' : 'Cleared') +
			' responsibility for @' +
			member.alias
		);
	}

	if (action.startsWith('@'))
		return send_room(
			host,
			current,
			{ alias: action.slice(1) },
			rest,
			signal,
		);

	if (action === 'plan')
		return plan_command(host, current, rest, ctx, watch);

	if (action === 'invite' || action === 'remove')
		return edit_members(host, current, action, rest, ctx);

	if (action === 'post') return post_update(host, current, rest, ctx);

	if (action === 'share')
		return share_view(
			host,
			current,
			ctx.session?.history({ structured: true }) ?? [],
			ctx,
		);

	if (action === 'history') return open();

	if (action === 'reply') return reply(host, current, rest, ctx);

	if (action === 'leave' || action === 'delete')
		return close_room(host, current, action, rest);

	if (action === 'rename') {
		if (
			rooms.some(
				(room) =>
					room.id !== current.id &&
					room.coordinator === current.coordinator &&
					room.name === rest,
			)
		)
			return `Room ${rest} already exists.`;
		store.rename(current.id, rest);

		return show({ ...current, name: rest });
	}

	return show(current);
}
