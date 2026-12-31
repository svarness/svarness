import { day_ms } from '@svarness/domain';
import { count_rows, type Database } from '../db.ts';

export type SessionRef = { workspace: string; id: string };

// Keep open and pinned sessions and their ancestors. For whole-session
// expiry, a recent descendant also keeps the tree; undo ages separately.
const spared = `WITH RECURSIVE kept(workspace, id) AS (
	SELECT json_extract(value, '$.workspace'), json_extract(value, '$.id')
	FROM json_each(?)
	UNION
	SELECT workspace, id FROM sessions
	WHERE pins_json NOT IN ('', '[]') OR updated >= ?
	UNION
	SELECT s.workspace, s.agent_of FROM kept k JOIN sessions s
		ON s.workspace = k.workspace AND s.id = k.id
	WHERE s.agent_of IS NOT NULL
)`;

export function expired_sessions(
	db: Database,
	days: number,
	now: number,
	keep: readonly SessionRef[] = [],
): SessionRef[] {
	if (!(days > 0)) return [];

	// Return every removed id so callers can clear per-session events and context.
	return db
		.prepare<
			SessionRef,
			[string, number]
		>(`${spared}, expired(workspace, id) AS (
			SELECT s.workspace, s.id FROM sessions s
			LEFT JOIN kept k ON k.workspace = s.workspace AND k.id = s.id
			WHERE s.agent_of IS NULL AND k.id IS NULL
			UNION ALL
			SELECT s.workspace, s.id FROM expired e JOIN sessions s
				ON s.workspace = e.workspace AND s.agent_of = e.id
		)
		SELECT workspace, id FROM expired`)
		.all(JSON.stringify(keep), now - days * day_ms);
}

type StoredParts = {
	changes?: { before?: unknown; after?: unknown }[];
};

export function without_undo_data(json: string): string | undefined {
	const parts: StoredParts = JSON.parse(json);
	let changed = false;

	for (const change of parts.changes ?? []) {
		if (change.after === undefined) continue;
		delete change.before;
		delete change.after;
		changed = true;
	}

	return changed ? JSON.stringify(parts) : undefined;
}

export function trim_undo_data(
	db: Database,
	days: number,
	now: number,
	keep: readonly SessionRef[] = [],
): number {
	if (!(days > 0)) return 0;

	const rows = db
		.prepare<
			{ id: number; parts_json: string },
			[string, null, number]
		>(
			`${spared}
			SELECT m.id, m.parts_json FROM messages m
			JOIN turns t ON t.id = m.turn_id
			JOIN sessions s ON s.workspace = t.workspace AND s.id = t.session_id
			LEFT JOIN kept k ON k.workspace = s.workspace AND k.id = s.id
			WHERE m.parts_json LIKE '%"changes"%' AND s.updated < ? AND k.id IS NULL`,
		)
		.all(JSON.stringify(keep), null, now - days * day_ms);

	const write = db.prepare(
		'UPDATE messages SET parts_json = ? WHERE id = ?',
	);

	let trimmed = 0;

	for (const row of rows) {
		const json = without_undo_data(row.parts_json);

		if (json === undefined) continue;
		write.run(json, row.id);
		trimmed++;
	}

	return trimmed;
}

export function history_counts(db: Database) {
	return {
		sessions: count_rows(db, 'sessions'),
		turns: count_rows(db, 'turns'),
		messages: count_rows(db, 'messages'),
	};
}
