import { execFileSync } from 'node:child_process';
import {
	mkdir,
	mkdtemp,
	realpath,
	rm,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll } from 'vite-plus/test';

export function fixture_git(cwd: string, ...args: string[]) {
	return execFileSync(
		'git',
		[
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'-c',
			'commit.gpgsign=false',
			'-c',
			'core.hooksPath=/dev/null',
			...args,
		],
		{ cwd, encoding: 'utf8' },
	).trimEnd();
}

export async function write_files(
	root: string,
	files: Record<string, string>,
) {
	for (const [path, text] of Object.entries(files)) {
		const file = join(root, path);
		await mkdir(dirname(file), { recursive: true });
		await writeFile(file, text);
	}
}

export async function eval_workspace() {
	const scratch = await realpath(
		await mkdtemp(join(tmpdir(), 'svarness-eval-')),
	);

	afterAll(() => rm(scratch, { recursive: true, force: true }));

	async function repo(files: Record<string, string>) {
		const root = await mkdtemp(join(scratch, 'repo-'));
		fixture_git(root, 'init', '-q');
		await write_files(root, files);
		fixture_git(root, 'add', '-A');
		fixture_git(root, 'commit', '-qm', 'first');

		return root;
	}

	return { scratch, repo };
}
