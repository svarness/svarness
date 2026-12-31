import type { ChatMessage } from '@svarness/domain';
import type { Database } from '../db.ts';
import type { open_titles } from './titles.ts';
import type { SaveTranscript } from './transcript.ts';

export function open_branches(
	db: Database,
	titles: ReturnType<typeof open_titles>,
	save: SaveTranscript,
) {
	const insert = db.prepare(
		`INSERT INTO sessions (workspace, id, title, updated, parent_id, parent_turn, provider, model, thinking)
		SELECT workspace, ?, 'Untitled', ?, id, ?, provider, model, thinking FROM sessions WHERE workspace = ? AND id = ?`,
	);

	return db.transaction(
		(
			workspace: string,
			from: string,
			turn: number | null,
			id: string,
			messages: readonly ChatMessage[],
			name?: string,
		) => {
			if (titles.get(workspace, id))
				throw new Error('Session already exists.');

			if (turn !== null && (!Number.isInteger(turn) || turn < 0))
				throw new Error('Invalid turn to branch from.');

			const added = insert.run(id, Date.now(), turn, workspace, from);

			if (!added.changes)
				throw new Error('Session to branch from not found.');

			if (name) titles.set(workspace, id, name);
			save(workspace, id, messages);
		},
	);
}
