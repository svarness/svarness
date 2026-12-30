import type { ChatMessage } from '@svarness/domain';
import type { Database } from '@svarness/sqlite';
import { clean_title } from './titles.ts';
import type { SaveTranscript } from './transcript.ts';

export type AgentSummary = {
	id: string;
	name: string;
	title: string;
	updated: number;
	panel_hidden: number;
	call: string | null;
};

export function open_agents(db: Database, save: SaveTranscript) {
	const of_session = db.prepare<
		AgentSummary,
		[string, string]
	>(`SELECT id, agent_name AS name, title, updated, panel_hidden, agent_call AS call FROM sessions
		WHERE workspace = ? AND agent_of = ? ORDER BY rowid`);

	const descendants = db.prepare<
		{ id: string; name: string; parent: string },
		[string, string]
	>(`WITH RECURSIVE tree(id) AS (
		SELECT ?2
		UNION
		SELECT s.id FROM tree JOIN sessions s ON s.agent_of = tree.id
		WHERE s.workspace = ?1
	)
	SELECT s.id, s.agent_name AS name, s.agent_of AS parent
	FROM tree JOIN sessions s ON s.id = tree.id
	WHERE s.workspace = ?1 AND s.id <> ?2 ORDER BY s.rowid`);

	const hide = db.prepare(`UPDATE sessions SET panel_hidden = 1
		WHERE workspace = ? AND agent_of = ? AND id = ?`);

	const link = db.prepare<
		{ agent_of: string | null; agent_name: string | null },
		[string, string]
	>(
		'SELECT agent_of, agent_name FROM sessions WHERE workspace = ? AND id = ?',
	);

	const add = db.prepare(
		`INSERT INTO sessions (workspace, id, title, updated, agent_of, agent_name, agent_call)
		VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(workspace, id) DO NOTHING`,
	);

	const delete_session = db.prepare(
		'DELETE FROM sessions WHERE workspace = ? AND id = ?',
	);

	return {
		save: db.transaction(
			(
				workspace: string,
				coordinator: string,
				id: string,
				name: string,
				messages: readonly ChatMessage[],
				call?: string,
			) => {
				const label = clean_title(name);

				if (!label) throw new Error('An agent needs a name.');

				if (id === coordinator)
					throw new Error('An agent is not its own coordinator.');

				if (!link.get(workspace, coordinator))
					throw new Error('Coordinator session not found.');

				const stored = link.get(workspace, id);

				if (stored && stored.agent_of !== coordinator)
					throw new Error('Session is not an agent of this session.');
				add.run(
					workspace,
					id,
					label,
					Date.now(),
					coordinator,
					label,
					call ?? null,
				);
				save(workspace, id, messages);
			},
		),
		identity: (workspace: string, id: string) => {
			const row = link.get(workspace, id);

			return row?.agent_of && row.agent_name
				? { parent: row.agent_of, name: row.agent_name }
				: undefined;
		},
		list: (workspace: string, coordinator: string) =>
			of_session.all(workspace, coordinator),
		descendants: (workspace: string, coordinator: string) =>
			descendants.all(workspace, coordinator),
		hide: (workspace: string, coordinator: string, id: string) =>
			hide.run(workspace, coordinator, id).changes > 0,
		remove: (workspace: string, id: string) =>
			delete_session.run(workspace, id).changes > 0,
	};
}
