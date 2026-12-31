import { temp_folder } from '@svarness/domain/testing';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import { git_identity, placeholder_note } from '../index.ts';

let repo: string;
const saved = { ...process.env };

function git(cwd: string, ...args: string[]) {
	return execFileSync('git', args, { cwd, encoding: 'utf8' });
}

beforeEach(() => {
	repo = temp_folder('svarness-identity-test-');
	process.env.GIT_CONFIG_GLOBAL = '/dev/null';
	process.env.GIT_CONFIG_NOSYSTEM = '1';
	process.env.GIT_CONFIG_COUNT = '0';

	for (const key of Object.keys(process.env))
		if (/^GIT_(AUTHOR|COMMITTER)_/.test(key)) delete process.env[key];
	git(repo, 'init', '-q', '-b', 'main');
});

afterEach(() => {
	process.env = { ...saved };
});

const set_identity = () => {
	git(repo, 'config', 'user.name', 'Ada Lovelace');
	git(repo, 'config', 'user.email', 'ada@example.com');
};

test('the identity is what git config gives', async () => {
	set_identity();

	expect(await git_identity(repo)).toEqual({
		name: 'Ada Lovelace',
		email: 'ada@example.com',
		placeholder: false,
	});
});

test('a part the user has not set is the placeholder, and says so', async () => {
	git(repo, 'config', 'user.email', 'ada@example.com');
	const identity = await git_identity(repo);

	expect(identity).toEqual({
		name: 'svarness',
		email: 'ada@example.com',
		placeholder: true,
	});
	expect(placeholder_note(identity)).toContain('svarness');
});
