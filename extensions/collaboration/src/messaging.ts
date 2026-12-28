import type { HarnessApi, SessionPeer } from 'svarness';
import type { RoomMessaging, RoomSnapshot } from './types.ts';

type Agents = {
	self(): SessionPeer;
	agents(parent?: string): (SessionPeer & { status?: string })[];
	request?: RoomMessaging['request'];
	parts?: RoomMessaging['parts'];
	local_ids?: RoomMessaging['local_ids'];
	peers(signal: AbortSignal): Promise<SessionPeer[]>;
	send(
		id: string,
		text: string,
		signal: AbortSignal,
	): Promise<string>;
};

function is_agents(value: unknown): value is Agents {
	return (
		typeof value === 'object' &&
		value !== null &&
		['self', 'agents', 'peers', 'send'].every(
			(key) => typeof Reflect.get(value, key) === 'function',
		)
	);
}

export function room_messaging(
	api: HarnessApi,
	lifetime: AbortSignal,
): RoomMessaging | undefined {
	const agents = api.provided('agents.messaging').find(is_agents);
	const session = api.session(lifetime);
	const owner = session?.id();

	if (!agents || !session || !owner) return;

	// Hosts predating classification still support full listening turns.
	const classifier = session as typeof session &
		Pick<RoomMessaging, 'classify'>;

	return {
		classify: classifier.classify?.bind(session),
		handoff: (destination) =>
			session.legacy('collaboration', destination) as RoomSnapshot,
		redact: (text) => session.redact(text),
		notify: api.notify,
		lifetime: () => lifetime,
		self: () => agents.self(),
		retain(peer) {
			if (peer.id === owner && !session.title())
				session.rename(peer.name);
		},
		agents: (parent) =>
			agents.agents(parent).map((agent) => ({
				...agent,
				kind: 'agent',
				owner: parent ?? owner,
			})),
		parts(id) {
			if (id !== owner) return agents.parts?.(id);
			const reply = session.history({ structured: true }).at(-1);

			return reply?.role === 'assistant' ? reply.parts : undefined;
		},
		request: agents.request,
		local_ids: agents.local_ids,
		peers: (signal) => agents.peers(signal),
		async deliver({ id }, text, signal, receipt, display) {
			lifetime.throwIfAborted();
			signal.throwIfAborted();

			if (id !== owner || !receipt)
				return agents.send(id, text, signal);
			session.enqueue(text, receipt, display);

			return 'Queued';
		},
		record(_local, post, recipient, outcome) {
			session.record_delivery('room', post, recipient, outcome);
		},
	};
}
