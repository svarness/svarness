import type {
	HarnessApi,
	MentionProvider,
	PeerLetter,
} from 'svarness';
import {
	local_members,
	receive_pending,
	room_presentation,
} from './delivery.ts';
import { connect_rooms } from './handoff.ts';
import { room_messaging, type MessagingApi } from './messaging.ts';
import { participant_targets } from './participants.ts';
import {
	participant_tools,
	plan_tool_names,
	plan_tools,
} from './plan/tools.ts';
import { manage_rooms } from './room/manager.ts';
import type { RoomHost, RoomRecord } from './types.ts';
import { worker_activity } from './worker-activity.ts';

const room_command_info = {
	name: 'room',
	description:
		'Open rooms and direct messages: list to manage • listen on/off • responsibility @name • share a view • plan for tasks',
};

type CollaborationApi = MessagingApi &
	Pick<
		HarnessApi,
		| 'config_dir'
		| 'provide'
		| 'register_mentions'
		| 'on'
		| 'register_tool_source'
		| 'register_command'
	> & { events: Pick<HarnessApi['events'], 'on'> };

export default function register_collaboration(
	api: CollaborationApi,
) {
	const command = '/' + room_command_info.name;
	let host: RoomHost | undefined;
	let close: (() => void) | undefined;
	let timer: ReturnType<typeof setInterval> | undefined;
	const listeners = new Set<(current?: RoomRecord) => void>();

	function watch(listener: (current?: RoomRecord) => void) {
		if (host) listener(host.store.selection(host.self().id).current);
		listeners.add(listener);

		return () => listeners.delete(listener);
	}

	function refresh(connection: RoomHost) {
		const { store } = connection;
		const self = connection.self();
		const { rooms, current } = store.selection(self.id);
		const name = current?.name;

		title(name && 'Room: ' + name);

		if (rooms.length) connection.retain(self);

		for (const listener of listeners) listener(current);
	}

	function disconnect() {
		clearInterval(timer);

		for (const listener of listeners) listener(undefined);
		listeners.clear();
		close?.();
		close = undefined;
		host = undefined;
		title();
	}

	function connect(signal: AbortSignal) {
		const messaging = room_messaging(api, signal);

		if (!messaging) return;
		const rooms = connect_rooms(api.config_dir, messaging);
		const connection = rooms.host;
		close = rooms.close;
		host = connection;
		let revision: number | undefined;

		function poll() {
			try {
				// Process exit alone doesn't change SQLite's data version.
				const members = local_members(connection);

				for (const id of members) connection.store.recover(id);
				const next = connection.store.revision();

				if (next === revision) return;
				revision = next;
				refresh(connection);
				void receive_pending(connection, members).catch((error) =>
					connection.notify(String(error)),
				);
			} catch (error) {
				connection.notify(String(error));
			}
		}

		poll();
		timer = setInterval(poll, 1000);
		timer.unref();
	}

	const mentions: MentionProvider = {
		command,
		title: 'Files • Sessions • Agents',
		scoped_title: 'Room members',
		targets: async (only, signal) =>
			host ? participant_targets(host, command, only, signal) : [],
	};

	api.provide(
		'agents.child-tools',
		(identity: () => string | undefined) =>
			participant_tools(() => host, identity),
	);
	const activity = worker_activity();
	api.events.on('agents:activity', (event) => {
		if (host) activity.receive(host, event);
	});
	api.provide(
		'agents.peer-format',
		(mail: PeerLetter) => host && room_presentation(host, mail),
	);
	const title = api.register_mentions(mentions);
	api.on('session_start', ({ signal }) => connect(signal));
	api.on('session_end', disconnect);
	api.register_tool_source(plan_tool_names, () =>
		host ? plan_tools(host, activity.reference) : [],
	);
	api.on('dispose', disconnect);
	api.register_command({
		...room_command_info,
		async run(args, ctx) {
			if (!ctx.session) return 'Rooms need a live session.';

			if (!host)
				return 'Install or enable the Agents extension, then run /reload.';
			const connection = host;

			const result = await manage_rooms(connection, args, ctx, watch);

			if (!ctx.signal.aborted) refresh(connection);

			return result;
		},
	});
}
