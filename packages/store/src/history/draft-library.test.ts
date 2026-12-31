import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { open_history, open_history_database } from './index.ts';

test('explicitly saved text survives a restart without entering the transcript or crossing workspaces', () => {
	using dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-drafts-'),
	);

	const path = join(dir.path, 'history.db');

	const draft = {
		kind: 'draft',
		name: 'fix',
		text: '🐧\n  `x`',
		caret: 2,
	} as const;

	const snippet = {
		...draft,
		kind: 'snippet',
		text: 'pnpm test',
	} as const;

	{
		using db = open_history_database(path);
		const library = open_history(db).library('first');
		library.save({ ...draft, text: 'replace me' });
		library.save(draft);
		library.save(snippet);
	}

	using db = open_history_database(path);
	const history = open_history(db);
	expect(history.list('first')).toEqual([]);
	expect(history.library('other').list()).toEqual([]);
	const library = history.library('first');
	expect(library.list()).toContainEqual(draft);
	library.remove(draft);
	expect(library.list()).toEqual([snippet]);
});
