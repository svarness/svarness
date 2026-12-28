import { rejects } from 'node:assert/strict';
import {
	existsSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import type { LocalWorkspace } from 'svarness';
import { beforeEach, expect, test } from 'vite-plus/test';
import { checkout } from './checkout.ts';
import {
	author,
	git,
	git_repo,
	helpers,
	temp_folder,
} from './testing/repo.ts';
import { open_worktree } from './worktree.ts';

let repo: string;
let data: string;

beforeEach(() => {
	({ repo, data } = git_repo({ 'a.txt': 'one\n' }));
});

const branches = () =>
	git(repo, 'branch', '--format=%(refname:short)').trim().split('\n');

test('a worktree is a new branch from HEAD, outside the checkout', async () => {
	const tree = await open_worktree(repo, 'a', helpers);

	expect(tree.branch).toBe('agents/a');
	expect(readFileSync(join(tree.root, 'a.txt'), 'utf8')).toBe(
		'one\n',
	);
	expect(git(tree.root, 'branch', '--show-current').trim()).toBe(
		'agents/a',
	);
	expect(git(repo, 'status', '--porcelain')).toBe('');
	expect(
		tree.root.startsWith(
			join(realpathSync(data), 'svarness', 'worktrees'),
		),
	).toBe(true);
	expect(tree.notes).toEqual([]);
	await tree.close();
});

test('a worktree is refused outside a git repository', async () => {
	const plain = temp_folder();

	await rejects(open_worktree(plain, 'a', helpers), {
		message: /not in one/,
	});
});

test('a repository with no commit is refused', async () => {
	const empty = temp_folder();

	git(empty, 'init', '-q');
	await rejects(open_worktree(empty, 'a', helpers), {
		message: /has none/,
	});
});

test('names that are not safe folder names are refused', async () => {
	for (const name of ['', '../x', 'a/b', '-x', 'a b'])
		await rejects(open_worktree(repo, name, helpers), {
			message: /usable agent name/,
		});
});

test('uncommitted changes are not carried over, and a note says so', async () => {
	writeFileSync(join(repo, 'a.txt'), 'changed\n');
	writeFileSync(join(repo, 'new.txt'), 'new\n');
	const tree = await open_worktree(repo, 'a', helpers);

	expect(readFileSync(join(tree.root, 'a.txt'), 'utf8')).toBe(
		'one\n',
	);
	expect(existsSync(join(tree.root, 'new.txt'))).toBe(false);
	expect(tree.notes.join(' ')).toContain('uncommitted changes');
	await tree.close();
	expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('changed\n');
});

test('closing with no changes removes the folder and the branch', async () => {
	const tree = await open_worktree(repo, 'a', helpers);
	const result = await tree.close();

	expect(result).toEqual({
		branch: 'agents/a',
		kept: false,
		commits: 0,
		diffstat: '',
		base: git(repo, 'rev-parse', 'HEAD').trim(),
	});
	expect(existsSync(tree.root)).toBe(false);
	expect(branches()).toEqual(['main']);
	expect(await tree.close()).toBe(result);
});

test('closing commits what is left and keeps the branch', async () => {
	const tree = await open_worktree(repo, 'a', helpers);
	writeFileSync(join(tree.root, 'a.txt'), 'one\ntwo\n');
	writeFileSync(join(tree.root, 'b.txt'), 'b\n');
	const result = await tree.close();

	expect(result).toMatchObject({
		branch: 'agents/a',
		kept: true,
		commits: 1,
	});
	expect(author(repo, result.branch)).toBe(
		'Ada Lovelace <ada@example.com> / Ada Lovelace <ada@example.com>',
	);
	expect(result.note).toBeUndefined();
	expect(result.diffstat).toContain('a.txt');
	expect(result.diffstat).toContain('b.txt');
	expect(result.diffstat).toContain('2 files changed');
	expect(existsSync(tree.root)).toBe(false);
	expect(branches()).toEqual(['agents/a', 'main']);
	expect(
		git(repo, 'log', '-1', '--format=%s', 'agents/a').trim(),
	).toBe('Agent a: changes left in the worktree');
	expect(git(repo, 'status', '--porcelain')).toBe('');
	expect(readFileSync(join(repo, 'a.txt'), 'utf8')).toBe('one\n');
});

test('closing keeps the commits an agent made itself', async () => {
	const tree = await open_worktree(repo, 'a', helpers);
	writeFileSync(join(tree.root, 'c.txt'), 'c\n');
	git(tree.root, 'add', '.');
	git(tree.root, 'commit', '-q', '-m', 'mine');
	const result = await tree.close();

	expect(result).toMatchObject({ kept: true, commits: 1 });
	expect(
		git(repo, 'log', '-1', '--format=%s', 'agents/a').trim(),
	).toBe('mine');
});

test('a kept branch blocks a new agent of the same name', async () => {
	const tree = await open_worktree(repo, 'a', helpers);
	writeFileSync(join(tree.root, 'b.txt'), 'b\n');
	await tree.close();
	await rejects(open_worktree(repo, 'a', helpers), {
		message: /already exists/,
	});
});

test('a worktree commit uses the supplied fallback identity and reports its note', async () => {
	const tree = await open_worktree(repo, 'x', {
		...helpers,
		git_identity: async () => ({
			name: 'Fallback',
			email: 'fallback@example.com',
			args: [
				'-c',
				'user.name=Fallback',
				'-c',
				'user.email=fallback@example.com',
			],
			note: 'Missing git identity',
		}),
	});

	writeFileSync(join(tree.root, 'b.txt'), 'new\n');
	const result = await tree.close();

	expect(author(repo, result.branch)).toBe(
		'Fallback <fallback@example.com> / Fallback <fallback@example.com>',
	);
	expect(result.note).toBe('Missing git identity');
});

test('the agent is told which checkout its local operations target', async () => {
	const local = checkout(
		{
			cwd: repo,
			checkout: async (root) => ({ root }) as LocalWorkspace['ports'],
		},
		helpers,
	);

	const tree = await local.worktree!('a');

	try {
		expect(
			git(tree.ports.root, 'branch', '--show-current').trim(),
		).toBe(tree.branch);
		expect(tree.intro).toContain(
			`worktree of your own at ${tree.ports.root}`,
		);
		expect(tree.intro).toContain(`user's checkout at ${repo}`);
	} finally {
		await tree.close();
	}
});

test('a failed local setup releases the new worktree and branch', async () => {
	const local = checkout(
		{
			cwd: repo,
			checkout: async () => {
				throw new Error('Cannot open');
			},
		},
		helpers,
	);

	await rejects(local.worktree!('a'), /Cannot open/);
	expect(branches()).toEqual(['main']);
	expect(
		git(repo, 'worktree', 'list').trim().split('\n'),
	).toHaveLength(1);
});
