import type {
	ExtensionSession,
	HarnessApi,
	SessionPeer,
} from 'svarness';
import * as v from 'valibot';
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

const agent_methods = v.object({
	self: v.function(),
	agents: v.function(),
	peers: v.function(),
	send: v.function(),
	request: v.optional(v.function()),
	parts: v.optional(v.function()),
	local_ids: v.optional(v.function()),
});

function is_agents(value: unknown): value is Agents {
	return v.is(agent_methods, value);
}

export type RoomSession = Pick<
	ExtensionSession,
	| 'id'
	| 'title'
	| 'rename'
	| 'enqueue'
	| 'record_delivery'
	| 'legacy'
	| 'redact'
	| 'history'
> &
	Partial<Pick<ExtensionSession, 'classify'>>;

export type MessagingApi = Pick<HarnessApi, 'provided' | 'notify'> & {
	session(signal: AbortSignal): RoomSession | undefined;
};

export function room_messaging(
	api: MessagingApi,
	lifetime: AbortSignal,
): RoomMessaging | undefined {
	const agents = api.provided('agents.messaging').find(is_agents);
	const session = api.session(lifetime);
	const owner = session?.id();

	if (!agents || !session || !owner) return;

	return {
		// Hosts predating classification still support full listening turns.
		classify: session.classify?.bind(session),
		// SAFETY: the collaboration key selects the host's channel snapshot.
		// open_store checks its format before importing it.
		handoff: (destination) =>
			session.legacy('collaboration', destination) as RoomSnapshot,
		redact: (text) => session.redact(text),
		notify: (message) => api.notify(message),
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
