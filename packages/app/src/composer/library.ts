import type { History, SavedDraft } from '@svarness/history';
import { replace_private_file } from '@svarness/model/auth-file';
import { snippet_dir_parts } from '@svarness/rules';
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

type Entry = SavedDraft & { scope?: 'personal' | 'project' };

export function composer_library(
	workspace: string,
	saved: ReturnType<History['library']>,
) {
	const dirs = snippet_dir_parts(workspace, homedir(), process.env);

	const folders = {
		personal: join(...dirs.personal),
		project: join(...dirs.project),
	};

	function path(scope: keyof typeof folders, name: string) {
		const file = `${name}.md`;

		if (basename(file) !== file)
			throw new Error('Use a filename, not a path.');

		return join(folders[scope], file);
	}

	function list(kind?: SavedDraft['kind']): Entry[] {
		const drafts: SavedDraft[] = [];
		const snippets = new Map<string, Entry>();

		for (const item of saved.list()) {
			if (item.kind === 'draft') drafts.push(item);
			else snippets.set(item.name, item);
		}

		if (kind === 'draft') return drafts;

		for (const scope of ['personal', 'project'] as const) {
			const folder = folders[scope];

			if (!existsSync(folder)) continue;

			for (const file of readdirSync(folder, {
				withFileTypes: true,
			})) {
				if (!file.isFile() || !file.name.endsWith('.md')) continue;
				const name = basename(file.name, '.md');
				snippets.set(name, {
					kind: 'snippet',
					name,
					scope,
					caret: 0,
					// Read on insertion so an open picker sees the latest edit.
					get text() {
						return readFileSync(path(scope, name), 'utf8')
							.replaceAll('\r\n', '\n')
							.replace(/\n$/, '');
					},
				});
			}
		}

		const entries = [...snippets.values()].sort((a, b) =>
			a.name.localeCompare(b.name),
		);

		return kind === 'snippet' ? entries : [...drafts, ...entries];
	}

	return {
		list,
		save(item: SavedDraft) {
			if (item.kind === 'draft') return saved.save(item);
			const file = path('project', item.name);
			mkdirSync(folders.project, { recursive: true });
			replace_private_file(file, item.text + '\n');
			saved.remove(item);
		},
		remove(item: Entry) {
			if (item.scope) unlinkSync(path(item.scope, item.name));
			else saved.remove(item);
		},
	};
}
