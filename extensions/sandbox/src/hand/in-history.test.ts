import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
	chmod,
	mkdtemp,
	readFile,
	readdir,
	rm,
	symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vite-plus/test';
import { create_offline_test_provider } from '../testing/offline-provider.ts';
import {
	git_helpers,
	init_repo,
	put,
	run_git,
} from '../testing/repo.ts';
import { shell_step } from '../transfer.ts';
import { hand_back } from './back.ts';
import { hand_in } from './in.ts';

const base = await mkdtemp(join(tmpdir(), 'svarness-history-'));

afterAll(() => rm(base, { recursive: true, force: true }));

async function git(repo: string, ...args: string[]) {
	return (await run_git(repo, args)).trim();
}

async function commit(repo: string, message: string, who = 'Test') {
	await git(repo, 'add', '-A');
	const author = `${who} <${who.toLowerCase()}@example.com>`;
	await git(repo, 'commit', '-q', '--author', author, '-m', message);
}

async function new_repo(branch = 'main') {
	const repo = await mkdtemp(join(base, 'repo-'));
	await init_repo(repo, branch);

	return repo;
}

async function repo_with_history() {
	const repo = await new_repo();
	await put(repo, 'a.txt', 'one\ntwo\n');
	await put(repo, 'gone.txt', 'gone\n');
	await commit(repo, 'first', 'Alice');
	await put(repo, 'a.txt', 'one\ntwo\nthree\n');
	await commit(repo, 'second', 'Bob');
	await git(repo, 'switch', '-q', '-c', 'work');
	await put(repo, 'b.txt', 'b\n');
	await commit(repo, 'third', 'Carol');

	return repo;
}

async function hand_in_repo(
	repo: string,
	transfer: 'api' | 'shell' = 'api',
) {
	const sandbox = await create_offline_test_provider({
		folder: await mkdtemp(join(base, 'sandbox-')),
		transfer,
	}).open('agent');

	const input = {
		repo,
		sandbox,
		name: sandbox.name,
		helpers: git_helpers,
	};

	const handed = await hand_in(input);

	const sh = async (command: string) =>
		(await shell_step(sandbox, command)).trim();

	async function hand_back_diff() {
		const back = await hand_back({ ...input, hand_in: handed });
		expect(back.changed).toBe(true);

		return git(repo, 'diff', '--name-status', 'HEAD', back.commit);
	}

	return { root: sandbox.root, handed, sh, hand_back_diff };
}

describe.each(['api', 'shell'] as const)(
	'over %s transfer',
	(transfer) => {
		test('returns the original commits and appends only unfinished edits', async () => {
			const repo = await repo_with_history();

			const { root, sh, hand_back_diff } = await hand_in_repo(
				repo,
				transfer,
			);

			await put(root, 'one', 'first\n');
			await commit(root, 'First change\n\nWith details.', 'Dana');
			await put(root, 'two', 'second\n');
			await commit(root, 'Second change', 'Eli');
			const tip = await sh('git rev-parse HEAD');
			await put(root, 'two', 'unfinished\n');
			await put(root, 'three', 'untracked\n');
			await put(repo, '.git/FETCH_HEAD', 'untouched\n');
			expect(await hand_back_diff()).toBe('A\tone\nA\tthree\nA\ttwo');
			expect(await git(repo, 'rev-parse', 'agents/agent^')).toBe(tip);
			expect(await git(repo, 'show', 'agents/agent:two')).toBe(
				'unfinished',
			);
			expect(await git(repo, 'show', 'agents/agent^:two')).toBe(
				'second',
			);
			expect(
				await readFile(join(repo, '.git/FETCH_HEAD'), 'utf8'),
			).toBe('untouched\n');
		});

		test('history goes in with the working tree, and only agent edits come back', async () => {
			const repo = await repo_with_history();
			await put(repo, 'a.txt', 'one\ntwo\nthree\nuncommitted\n');
			await put(repo, 'new.txt', 'new\n');
			await rm(join(repo, 'gone.txt'));

			const { root, handed, sh, hand_back_diff } = await hand_in_repo(
				repo,
				transfer,
			);

			expect(handed.history.sent).toBe(true);
			expect(await sh('git log --format=%s')).toBe(
				'svarness baseline\nthird\nsecond\nfirst',
			);
			expect(await sh('git branch --show-current')).toBe('work');
			expect(await sh('git rev-parse HEAD^')).toBe(
				await git(repo, 'rev-parse', 'HEAD'),
			);
			expect(await sh('git rev-parse HEAD')).toBe(handed.baseline);
			expect(await sh('git status --porcelain')).toBe('');
			expect(await sh('cat a.txt new.txt')).toBe(
				'one\ntwo\nthree\nuncommitted\nnew',
			);
			expect(existsSync(join(root, 'gone.txt'))).toBe(false);

			expect(
				await sh(
					'git blame --line-porcelain a.txt | grep "^author "',
				),
			).toBe('author Alice\nauthor Alice\nauthor Bob\nauthor Test');
			expect(await sh('git log -1 --format=%an,%ae HEAD')).toBe(
				'Test,test@example.com',
			);
			expect(await sh('git diff --name-only main...HEAD')).toBe(
				'a.txt\nb.txt\ngone.txt\nnew.txt',
			);
			expect(await sh('git rev-parse main')).toBe(
				await git(repo, 'rev-parse', 'main'),
			);
			expect(await sh("git for-each-ref --format='%(refname)'")).toBe(
				'refs/heads/main\nrefs/heads/work\nrefs/svarness/baseline',
			);
			expect(await sh('git remote')).toBe('');
			expect(await readdir(join(root, '.git'))).not.toContainEqual(
				expect.stringContaining('svarness'),
			);

			const { note } = handed.history;
			expect(note).toContain(
				'git history: 3 commits (all that were sent, commits only on the default branch included)',
			);
			expect(note).toContain(
				'on branch work, and the default branch main, so git diff main...HEAD works',
			);
			expect(note).toContain(
				'There is no remote: you cannot push or fetch.',
			);
			expect(note).toContain('Stay on the branch you start on');

			await put(root, 'agent.txt', 'agent\n');
			await commit(root, 'First change\n\nWith details.', 'Dana');
			await put(root, 'agent.txt', 'next\n');
			await commit(root, 'Second change', 'Eli');
			await rm(join(root, 'new.txt'));
			expect(await hand_back_diff()).toBe('A\tagent.txt');
			expect(
				await git(
					repo,
					'log',
					'--reverse',
					'--format=%an <%ae> %B',
					'HEAD..agents/agent',
				),
			).toBe(
				'Dana <dana@example.com> First change\n\nWith details.\n\nEli <eli@example.com> Second change',
			);
			expect(
				await git(
					repo,
					'diff',
					'--name-only',
					'HEAD',
					'agents/agent^',
				),
			).toBe('agent.txt');
			expect(await git(repo, 'rev-parse', 'agents/agent^^')).toBe(
				await git(repo, 'rev-parse', 'HEAD'),
			);
		});

		test('a clean host sends only the bundle and the baseline is HEAD', async () => {
			const repo = await new_repo();
			const bytes = randomBytes(64 * 1024);
			await put(repo, 'data.bin', bytes);
			await commit(repo, 'binary');
			const { root, handed, sh } = await hand_in_repo(repo, transfer);
			expect(handed.files).toBe(0);
			expect(
				(await readFile(join(root, 'data.bin'))).equals(bytes),
			).toBe(true);
			expect(handed.baseline).toBe(
				await git(repo, 'rev-parse', 'HEAD'),
			);
			expect(handed.snapshot).toBe(handed.baseline);
			expect(await sh('git status --porcelain')).toBe('');
		});

		test('a file that became a folder', async () => {
			const repo = await repo_with_history();
			await rm(join(repo, 'a.txt'));
			await put(repo, 'a.txt/inner.txt', 'inner\n');

			const { root, sh, hand_back_diff } = await hand_in_repo(
				repo,
				transfer,
			);

			expect(await sh('cat a.txt/inner.txt')).toBe('inner');
			expect(await sh('git status --porcelain')).toBe('');
			await put(root, 'a.txt/more.txt', 'more\n');
			// The committed tree still has a file where the agent needs a directory.
			await expect(hand_back_diff()).rejects.toThrow(/separate/);
			expect(await git(repo, 'branch', '--list', 'agents/*')).toBe(
				'',
			);
			expect(await sh('cat a.txt/more.txt')).toBe('more');
		});

		test('a folder that became a file', async () => {
			const repo = await repo_with_history();
			await put(repo, 'dir/x.txt', 'x\n');
			await put(repo, 'dir/y/z.txt', 'z\n');
			await commit(repo, 'dir');
			await rm(join(repo, 'dir'), { recursive: true });
			await put(repo, 'dir', 'now a file\n');
			const { sh } = await hand_in_repo(repo, transfer);
			expect(await sh('cat dir')).toBe('now a file');
			expect(await sh('git status --porcelain')).toBe('');
		});

		test('a deletion the user staged', async () => {
			const repo = await repo_with_history();
			await git(repo, 'rm', '-q', 'gone.txt');

			const { root, handed, hand_back_diff } = await hand_in_repo(
				repo,
				transfer,
			);

			expect(existsSync(join(root, 'gone.txt'))).toBe(false);
			expect(
				await git(repo, 'ls-tree', '--name-only', handed.snapshot),
			).not.toContain('gone.txt');
			await put(root, 'q.txt', 'q\n');
			expect(await hand_back_diff()).toBe('A\tq.txt');
		});

		test('modes, symlinks and empty files survive', async () => {
			const repo = await repo_with_history();
			await put(repo, 'run.sh', '#!/bin/sh\n');
			await commit(repo, 'script');
			await chmod(join(repo, 'run.sh'), 0o755);
			await put(repo, 'empty.txt', '');
			await symlink('a.txt', join(repo, 'link'));
			const { handed, sh } = await hand_in_repo(repo, transfer);
			expect(handed.files).toBe(3);
			expect(await sh('test -x run.sh && echo x')).toBe('x');
			expect(await sh('readlink link')).toBe('a.txt');
			expect(await sh('test -f empty.txt && wc -c < empty.txt')).toBe(
				'0',
			);
			expect(await sh('git status --porcelain')).toBe('');
			expect(
				await git(
					repo,
					'diff',
					'--name-status',
					'HEAD',
					handed.snapshot,
				),
			).toBe('A\tempty.txt\nA\tlink\nM\trun.sh');
		});
	},
);

describe('history is withheld', () => {
	test('when the bundle is over the cap', async () => {
		const repo = await repo_with_history();
		await put(repo, 'big.bin', randomBytes(5 * 1024 * 1024));
		await commit(repo, 'big');
		const { handed, sh } = await hand_in_repo(repo, 'shell');
		expect(handed.history.sent).toBe(false);
		expect(handed.history.note).toMatch(
			/not sent: its history is 5\.\d MB as a bundle, over the 4 MB limit/,
		);
		expect(await sh('git log --format=%s')).toBe('svarness baseline');
		expect(await sh('ls big.bin')).toBe('big.bin');
	}, 60_000);

	test('a repository far over the cap is not bundled', async () => {
		const repo = await repo_with_history();
		await put(repo, 'huge.bin', randomBytes(17 * 1024 * 1024));
		await commit(repo, 'huge');
		await rm(join(repo, 'huge.bin'));
		const { handed } = await hand_in_repo(repo, 'shell');
		expect(handed.history.sent).toBe(false);
		expect(handed.history.note).toContain(
			'far over the 4 MB limit for a bundle',
		);
	}, 120_000);

	test('when the host clone is shallow', async () => {
		const origin = await repo_with_history();
		const repo = await mkdtemp(join(base, 'shallow-'));
		await git(
			base,
			'clone',
			'-q',
			'--depth',
			'1',
			`file://${origin}`,
			repo,
		);
		await git(repo, 'config', 'user.name', 'Test');
		await git(repo, 'config', 'user.email', 't@example.com');

		const { root, handed, sh, hand_back_diff } =
			await hand_in_repo(repo);

		expect(handed.history.sent).toBe(false);
		expect(handed.history.note).toContain('shallow clone');
		expect(await sh('git log --format=%s')).toBe('svarness baseline');
		await put(root, 'new', 'returned');
		await commit(root, 'Without history', 'Dana');
		expect(await hand_back_diff()).toBe('A\tnew');
		expect(
			await git(
				repo,
				'log',
				'-1',
				'--format=%an: %s',
				'agents/agent',
			),
		).toBe('Dana: Without history');
		expect(await git(repo, 'rev-parse', 'agents/agent^')).toBe(
			handed.head,
		);
	});
});

test('a detached HEAD', async () => {
	const repo = await repo_with_history();
	await git(repo, 'checkout', '-q', '--detach', 'HEAD~1');
	const { handed, sh } = await hand_in_repo(repo);
	expect(handed.history.note).toContain('a detached HEAD');
	expect(await sh('git branch --show-current')).toBe('');
	expect(await sh('git log --format=%s')).toBe('second\nfirst');
	expect(await sh('git diff --stat main...HEAD')).toBe('');
});

test('the branch is the default branch', async () => {
	const repo = await repo_with_history();
	await git(repo, 'switch', '-q', 'main');
	const { handed, sh } = await hand_in_repo(repo);
	expect(handed.history.note).toContain('on branch main.');
	expect(handed.history.note).not.toContain('default branch');
	expect(await sh('git log --format=%s')).toBe('second\nfirst');
	expect(await sh('git branch')).toBe('* main');
});

test('no default branch on this machine', async () => {
	const repo = await new_repo('feature');
	await put(repo, 'a.txt', 'a\n');
	await commit(repo, 'only');
	const { handed, sh } = await hand_in_repo(repo);
	expect(handed.history.sent).toBe(true);
	expect(handed.history.note).not.toContain('default branch');
	expect(await sh('git log --format=%s')).toBe('only');
});

test('the default branch only as origin/main', async () => {
	const repo = await repo_with_history();
	await git(repo, 'update-ref', 'refs/remotes/origin/main', 'main');
	await git(repo, 'branch', '-q', '-D', 'main');
	const { handed, sh } = await hand_in_repo(repo);
	expect(handed.history.note).toContain('default branch main');
	expect(await sh('git diff --name-only main...HEAD')).toBe('b.txt');
});

test('a repository with no commits says so', async () => {
	const repo = await new_repo();
	await expect(hand_in_repo(repo)).rejects.toThrow(/no commits yet/);
});

test('submodules and LFS rules are named in the note', async () => {
	const repo = await new_repo();
	const sub = await new_repo();
	await put(sub, 's.txt', 's\n');
	await commit(sub, 'sub');
	await put(
		repo,
		'.gitattributes',
		'*.bin filter=lfs diff=lfs merge=lfs -text\n',
	);
	await put(repo, 'a.txt', 'a\n');
	await commit(repo, 'first');
	await git(
		repo,
		'-c',
		'protocol.file.allow=always',
		'submodule',
		'add',
		'-q',
		sub,
		'vendor/sub',
	);
	await commit(repo, 'submodule');
	const { handed, sh } = await hand_in_repo(repo);
	expect(handed.history.sent).toBe(true);
	expect(handed.history.note).toContain('has submodules');
	expect(handed.history.note).toContain('uses Git LFS');
	expect(await sh('git log --format=%s')).toBe('submodule\nfirst');
	expect(await sh('git status --porcelain')).toBe('');
});

test('a file deleted from a folder of the checkout is gone in the sandbox', async () => {
	const repo = await repo_with_history();
	await put(repo, 'dir/x.txt', 'x\n');
	await commit(repo, 'dir');
	await rm(join(repo, 'dir'), { recursive: true });
	const { root } = await hand_in_repo(repo);
	expect(existsSync(join(root, 'dir/x.txt'))).toBe(false);
});

test('with core.autocrlf=true only changed files go in, with their working-tree line endings', async () => {
	const repo = await new_repo();
	await git(repo, 'config', 'core.autocrlf', 'true');
	await put(repo, 'a.txt', 'one\r\ntwo\r\n');
	await put(repo, 'b.txt', 'b\r\n');
	await commit(repo, 'first');
	const { handed: clean } = await hand_in_repo(repo);
	expect(clean.files).toBe(0);
	expect(clean.baseline).toBe(await git(repo, 'rev-parse', 'HEAD'));

	const changed = 'one\r\ntwo\r\nthree\r\n';
	await put(repo, 'a.txt', changed);
	const { root, handed, sh } = await hand_in_repo(repo);
	expect(handed.files).toBe(1);
	expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe(changed);
	expect(await sh('git show HEAD~1:b.txt')).toBe('b');
	expect(await sh('git diff --numstat HEAD~1 HEAD')).toBe(
		'3\t2\ta.txt',
	);
});
