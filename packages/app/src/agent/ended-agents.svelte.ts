import type { AgentStatus } from '@svarness/domain';
import type { SavedConversation } from '@svarness/domain/harness-api';
import type { AgentSummary, History } from '@svarness/store';
import type { AppServices } from '../services.ts';

type LiveStatus = (
	id: string,
	name: string,
) => AgentStatus | undefined;

export function load_ended_agents(
	history: History,
	workspace: string,
	coordinator: string,
	live?: LiveStatus,
	hidden?: (agent: SavedConversation) => void,
): SavedConversation[] {
	return history.agents(workspace, coordinator).flatMap((saved) => {
		if (saved.panel_hidden || live?.(saved.id, saved.name)) return [];

		if (!history.load(workspace, saved.id)) return [];

		const agent: SavedConversation = {
			name: saved.name,
			id: saved.id,
			hide() {
				if (
					live?.(saved.id, saved.name) ||
					!history.hide_agent(workspace, coordinator, saved.id)
				)
					return false;
				hidden?.(agent);

				return true;
			},
		};

		return [agent];
	});
}

export function track_ended_agents(
	services: Pick<
		AppServices,
		| 'resume_session'
		| 'new_session'
		| 'branch_session'
		| 'ended_agents'
		| 'agent_archive'
	>,
	history: History,
	workspace: string,
	live?: LiveStatus,
) {
	let ended = $state.raw<SavedConversation[]>([]);
	const resume = services.resume_session.bind(services);
	const start = services.new_session.bind(services);
	const branch = services.branch_session.bind(services);

	const status = (a: AgentSummary): AgentStatus | 'ended' =>
		live?.(a.id, a.name) ?? 'ended';

	services.agent_archive = {
		list: (parent) =>
			history
				.agents(workspace, parent)
				.map((a) => ({ id: a.id, name: a.name, status: status(a) })),
	};
	services.resume_session = (id) => {
		const agent = history.saved_agent(workspace, id);

		if (agent && live?.(id, agent.name))
			throw new Error(`Agent ${agent.name} is still running.`);
		resume(id);
		ended = load_ended_agents(
			history,
			workspace,
			id,
			live,
			(hidden) => {
				ended = ended.filter((a) => a !== hidden);
			},
		);
	};

	services.new_session = () => {
		start();
		ended = [];
	};

	services.branch_session = (...args) => {
		const draft = branch(...args);
		ended = [];

		return draft;
	};

	services.ended_agents = () => ended;
}
