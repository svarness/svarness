import { agent_labels } from '../agent/labels.ts';
import type { Choice } from '../commands/commands.ts';
import type { AppServices } from '../services.ts';

export function history_options(
	services?: AppServices,
	query?: string,
): Choice[] {
	const sessions = services?.list_sessions(query) ?? [];
	const current = services?.current_session();
	const ids = new Set(sessions.map((s) => s.id));

	const children = Map.groupBy(
		sessions.filter((s) => s.parent_id && ids.has(s.parent_id)),
		(s) => s.parent_id,
	);

	function origin(parent: string | null, turn: number | null) {
		if (!parent) return '';

		return turn === null ? ' (fork)' : ` (from turn ${turn + 1})`;
	}

	const option = (
		{
			id,
			title,
			updated,
			parent_id,
			parent_turn,
		}: (typeof sessions)[number],
		nested: boolean,
	): Choice => ({
		id,
		label:
			(nested ? '↳ ' : '') +
			(title || 'Untitled session') +
			origin(parent_id, parent_turn),
		description:
			new Date(updated).toLocaleString() +
			(id === current ? ' • current' : ''),
	});

	const out: Choice[] = [];

	function add_agents(parent: string, depth: number) {
		const agents = services?.agent_archive?.list(parent) ?? [];
		const label = agent_labels(agents);

		for (const agent of agents) {
			out.push({
				id: agent.id,
				label: `${'  '.repeat(depth)}↳ Agent ${label(agent)}`,
				description:
					agent.status + (agent.id === current ? ' • current' : ''),
			});
			add_agents(agent.id, depth + 1);
		}
	}

	function add(session: (typeof sessions)[number], depth: number) {
		out.push(option(session, depth > 0));
		add_agents(session.id, depth + 1);

		for (const child of children.get(session.id) ?? [])
			add(child, depth + 1);
	}

	for (const session of sessions)
		if (!(session.parent_id && ids.has(session.parent_id)))
			add(session, 0);

	return out;
}
