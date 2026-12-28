import type {
	ExtensionSession,
	ExtensionTool,
	HarnessApi,
	PeerLetter,
} from 'svarness';
import * as v from 'valibot';
import {
	peer_identity,
	peer_letter,
	type ExtensionPeerHost,
} from './peer/host.ts';
import { PeerInbox } from './peer/inbox.ts';
import type { AgentRequest } from './requests.ts';
import type { Team } from './team.ts';
import { bindings } from './tools.ts';

type ToolFactory = (
	identity: () => string | undefined,
) => ExtensionTool[];

export function child_tools(
	api: Pick<HarnessApi, 'provided'>,
	identity: () => string | undefined,
) {
	return api.provided('agents.child-tools').flatMap((factory) => {
		if (!v.is(v.function(), factory)) return [];
		// SAFETY: agents.child-tools providers accept an identity callback;
		// the result must be an array before we include it.
		const tools = (factory as ToolFactory)(identity);

		return Array.isArray(tools) ? tools : [];
	});
}

type MessagingSession = Pick<
	ExtensionSession,
	'identity' | 'call_tool' | 'record_delivery' | 'redact'
>;

export type MessagingApi = Pick<
	HarnessApi,
	| 'interactive'
	| 'conversations'
	| 'on'
	| 'provide'
	| 'provided'
	| 'inbox'
	| 'register_notice'
> &
	Pick<ExtensionPeerHost, 'helpers'> & {
		session(signal: AbortSignal): MessagingSession | undefined;
	};

export function register_messaging(
	api: MessagingApi,
	current: () => Team | undefined,
) {
	let inbox: PeerInbox | undefined;

	if (!api.interactive) return () => undefined;
	const sessions = new Map<string, MessagingSession>();
	const lifetime = new AbortController();

	function session(signal = lifetime.signal) {
		const handle = api.session(signal);

		if (!handle) throw new Error('No active session for messaging.');

		return handle;
	}

	function* roster(
		team: Team | undefined = current(),
		parent?: string,
	): Generator<{
		team: Team;
		id: string;
		parent?: string;
		name: string;
		status: string;
	}> {
		if (!team) return;

		for (const agent of team.agents) {
			if (!agent.accepts_messages) continue;
			const id = team.scope.session_of(agent.name);

			if (!id) continue;
			yield {
				team,
				id,
				parent,
				name: agent.name,
				status: agent.status,
			};
			const workers = team.workers(agent.name);

			if (workers) yield* roster(workers, id);
		}
	}

	function agents(parent?: string) {
		const workspace = session().identity().workspace;

		return Array.from(
			roster().filter((agent) => agent.parent === parent),
			({ id, name, status }) => ({ id, name, status, workspace }),
		);
	}

	api.register_notice(() => inbox?.notice ?? '');
	api.provide('agents.messaging', {
		self: () => session().identity(),
		agents,
		local_ids: () => Array.from(roster(), (agent) => agent.id),
		parts(id: string) {
			const entry = roster().find((item) => item.id === id);
			const agent = entry?.team.agent(entry.name);

			return agent?.active ? agent.child.report.parts : undefined;
		},
		request(id: string, request: AgentRequest) {
			const agent = roster().find((item) => item.id === id);

			if (!agent) throw new Error('Agent is no longer available.');
			agent.team.request(agent.name, request);
		},
		async peers(signal: AbortSignal) {
			const { name, input } = bindings.peers.list();

			const result = await session(signal).call_tool(name, input, {
				structured: true,
			});

			return v.parse(v.array(peer_identity), JSON.parse(result));
		},
		send(id: string, text: string, signal: AbortSignal) {
			const agent = agents().find((item) => item.id === id);

			const { name, input } = agent
				? bindings.agents.send(agent.name, text)
				: bindings.peers.send(id, text);

			return session(signal).call_tool(name, input);
		},
	});
	api.on('session_start', ({ id, signal }) => {
		const handle = api.session(signal);

		if (!handle) return;
		sessions.set(id, handle);
		inbox ??= new PeerInbox(
			{
				self: () => session().identity(),
				helpers: api.helpers,
				queue: api.inbox<PeerLetter>(),
				parse_identity: (value) => v.parse(peer_identity, value),
				parse_letter: (value) => v.parse(peer_letter, value),
				record: (local, post, recipient, outcome) =>
					sessions
						.get(local)
						?.record_delivery('peer', post, recipient, outcome),
			},
			() => api.provided('agents.peer-format'),
		);
		inbox.switch_session(true);
	});
	api.on('session_end', () => inbox?.switch_session(false));
	api.on('dispose', () => {
		lifetime.abort();
		inbox?.close();
		sessions.clear();
	});

	return () => inbox;
}
