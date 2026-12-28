import { execFileSync } from 'node:child_process';
import {
	mkdtempDisposableSync,
	realpathSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vite-plus/test';
import { error_text } from '../checked-tool.ts';
import type { GitHelpers } from '../git.ts';

export function temp_folder() {
	const dir = mkdtempDisposableSync(join(tmpdir(), 'agents-test-'));
	onTestFinished(() => dir.remove());

	return realpathSync(dir.path);
}

export const helpers: GitHelpers = {
	error_text,
	process_env({ base, set }) {
		if (base !== 'workspace')
			throw new Error('Expected workspace env');

		return {
			PATH: process.env.PATH,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			...set,
		};
	},
	async git_identity() {
		return {
			name: 'Ada Lovelace',
			email: 'ada@example.com',
			args: [
				'-c',
				'user.name=Ada Lovelace',
				'-c',
				'user.email=ada@example.com',
			],
		};
	},
};

export function git(cwd: string, ...args: string[]) {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		env: helpers.process_env({ base: 'workspace' }),
	});
}

export const author = (cwd: string, ref: string) =>
	git(cwd, 'log', '-1', '--format=%an <%ae> / %cn <%ce>', ref).trim();

export function git_repo(files: Record<string, string>) {
	const repo = temp_folder();
	const data = temp_folder();
	vi.stubEnv('XDG_DATA_HOME', data);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	git(repo, 'init', '-q', '-b', 'main');
	git(repo, 'config', 'user.name', 'Setup');
	git(repo, 'config', 'user.email', 'setup@example.com');

	for (const [name, text] of Object.entries(files))
		writeFileSync(join(repo, name), text);
	git(repo, 'add', '.');
	git(repo, 'commit', '-q', '-m', 'first');

	return { repo, data };
}
