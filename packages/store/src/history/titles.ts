import type { ChatMessage } from '@svarness/domain';
import type { Database } from '../db.ts';

const max_title_chars = 80;

export type TitleSource = 'derived' | 'auto' | 'manual';

export type Title = { title: string; source: TitleSource };

export function clean_title(text: string) {
	const one_line = text.trim().replace(/\s+/gu, ' ');

	return Array.from(one_line).slice(0, max_title_chars).join('');
}

function title_of(messages: readonly ChatMessage[]) {
	const first =
		messages.find(({ role }) => role === 'user') ?? messages[0];

	return clean_title(first.text) || 'Untitled';
}

export function open_titles(db: Database) {
	const upsert =
		db.prepare(`INSERT INTO sessions (workspace, id, title, title_source, updated)
		VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace, id) DO UPDATE SET
		rowid = excluded.rowid, title = excluded.title,
		title_source = excluded.title_source, updated = excluded.updated`);

	const read = db.prepare<
		{ title: string; title_source: TitleSource },
		[string, string]
	>(
		'SELECT title, title_source FROM sessions WHERE workspace = ? AND id = ?',
	);

	return {
		names: (keys: readonly [string, string][]) => {
			const rows = db
				.prepare<{ position: number; title: string }>(`
				SELECT k.key AS position, s.title FROM json_each(?) k
				JOIN sessions s ON s.workspace=json_extract(k.value,'$[0]') AND s.id=json_extract(k.value,'$[1]')
				WHERE s.title_source <> 'derived'`)
				.all(JSON.stringify(keys));

			return new Map(rows.map((row) => [row.position, row.title]));
		},
		for_save: (
			workspace: string,
			id: string,
			messages: readonly ChatMessage[],
		): Title => {
			const stored = read.get(workspace, id);

			return stored && stored.title_source !== 'derived'
				? { title: stored.title, source: stored.title_source }
				: { title: title_of(messages), source: 'derived' };
		},
		put: (
			workspace: string,
			id: string,
			{ title, source }: Title,
			updated: number,
		) => {
			upsert.run(workspace, id, title, source, updated);
		},
		set: (
			workspace: string,
			id: string,
			title: string,
			source: Exclude<TitleSource, 'derived'> = 'manual',
		) => {
			const name = clean_title(title);

			if (!name) throw new Error('A session name needs some text.');
			upsert.run(workspace, id, name, source, Date.now());

			return name;
		},
		get: (workspace: string, id: string): Title | undefined => {
			const stored = read.get(workspace, id);

			return stored
				? { title: stored.title, source: stored.title_source }
				: undefined;
		},
	};
}
