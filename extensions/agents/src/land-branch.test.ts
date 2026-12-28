import {
	chmodSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
	beforeEach,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vite-plus/test';
import { checkout } from './checkout.ts';
import { merge_branch, publish_branch } from './land-branch.ts';
import { author, git, git_repo, helpers } from './testing/repo.ts';
import { open_worktree } from './worktree.ts';

let repo: string;
let data: string;

beforeEach(() => {
	({ repo, data } = git_repo({
		'a.txt': 'one\ntwo\nthree\n',
		'b.txt': 'bee\n',
	}));
});

async function agent_branch() {
	const tree = await open_worktree(repo, 'x', helpers);

	writeFileSync(join(tree.root, 'a.txt'), 'one\nTWO\nthree\n');
	writeFileSync(join(tree.root, 'c.txt'), 'new\n');

	return tree.close();
}

const read = (name: string) => readFileSync(join(repo, name), 'utf8');
const head = () => git(repo, 'rev-parse', 'HEAD').trim();

const branch_tip = (branch: string) =>
	git(repo, 'rev-parse', '--verify', `refs/heads/${branch}^{commit}`);

test('a clean merge brings the branch in and keeps it', async () => {
	const reviewed = await agent_branch();
	const outcome = await merge_branch(repo, reviewed, helpers);

	expect(outcome.ok).toBe(true);
	expect(read('a.txt')).toBe('one\nTWO\nthree\n');
	expect(read('c.txt')).toBe('new\n');
	expect(git(repo, 'status', '--porcelain')).toBe('');
});

test('a merge when the checkout has moved on makes a merge commit', async () => {
	const reviewed = await agent_branch();

	writeFileSync(join(repo, 'b.txt'), 'moved on\n');
	git(repo, 'commit', '-qam', 'later');
	const outcome = await merge_branch(repo, reviewed, helpers);

	expect(outcome.ok).toBe(true);
	expect(author(repo, 'HEAD')).toBe(
		'Ada Lovelace <ada@example.com> / Ada Lovelace <ada@example.com>',
	);
	expect(read('b.txt')).toBe('moved on\n');
	expect(read('c.txt')).toBe('new\n');
	expect(
		git(repo, 'rev-list', '--parents', '-1', 'HEAD').split(' '),
	).toHaveLength(3);
});

test('a conflict leaves the checkout and the branch as they were', async () => {
	const reviewed = await agent_branch();

	writeFileSync(join(repo, 'a.txt'), 'one\nOTHER\nthree\n');
	git(repo, 'commit', '-qam', 'conflicting');
	writeFileSync(join(repo, 'b.txt'), 'unrelated edit\n');
	const before = head();
	const tip = branch_tip(reviewed.branch);
	const outcome = await merge_branch(repo, reviewed, helpers);

	expect(outcome.ok).toBe(false);

	if (!outcome.ok) {
		expect(outcome.reason).toContain('a.txt');
		expect(outcome.reason).toContain('conflicts');
	}

	expect(head()).toBe(before);
	expect(read('a.txt')).toBe('one\nOTHER\nthree\n');
	expect(read('b.txt')).toBe('unrelated edit\n');
	expect(branch_tip(reviewed.branch)).toBe(tip);
	expect(git(repo, 'status', '--porcelain')).toBe(' M b.txt\n');
	expect(() =>
		git(repo, 'rev-parse', '-q', '--verify', 'MERGE_HEAD'),
	).toThrow();
});

test.each([
	['modified', 'a.txt'],
	['untracked', 'c.txt'],
])('merge refuses to overwrite the %s file %s', async (_, file) => {
	const reviewed = await agent_branch();
	const tip = branch_tip(reviewed.branch);
	writeFileSync(join(repo, file), 'mine\n');

	expect(await merge_branch(repo, reviewed, helpers)).toEqual({
		ok: false,
		reason: expect.stringContaining(file),
	});
	expect(read(file)).toBe('mine\n');
	expect(branch_tip(reviewed.branch)).toBe(tip);
});

test('uncommitted changes elsewhere do not stop the merge', async () => {
	const reviewed = await agent_branch();

	writeFileSync(join(repo, 'b.txt'), 'wip\n');
	const outcome = await merge_branch(repo, reviewed, helpers);

	expect(outcome.ok).toBe(true);
	expect(read('b.txt')).toBe('wip\n');
	expect(read('c.txt')).toBe('new\n');
});

test('staged changes refuse the merge', async () => {
	const reviewed = await agent_branch();

	writeFileSync(join(repo, 'b.txt'), 'staged\n');
	git(repo, 'add', 'b.txt');
	const outcome = await merge_branch(repo, reviewed, helpers);

	expect(outcome.ok).toBe(false);

	if (!outcome.ok) expect(outcome.reason).toContain('staged');
});

test.each(['main', 'agents/nested/name'])(
	'neither merges nor publishes %s as an agent branch',
	async (branch) => {
		for (const act of [merge_branch, publish_branch]) {
			expect(await act(repo, { branch }, helpers)).toEqual({
				ok: false,
				reason: `${branch} is not a branch an agent made.`,
			});
		}
	},
);

function with_remote(answer: string) {
	const remote = join(data, 'remote.git');
	const bin = join(data, 'bin');

	git(data, 'init', '-q', '--bare', remote);
	git(repo, 'remote', 'add', 'origin', remote);
	git(repo, 'push', '-q', '-u', 'origin', 'main');
	mkdirSync(bin);
	writeFileSync(join(bin, 'gh'), `#!/bin/sh\n${answer}\n`);
	chmodSync(join(bin, 'gh'), 0o755);

	const path = process.env.PATH;

	process.env.PATH = `${bin}:${path}`;

	onTestFinished(() => {
		process.env.PATH = path;
	});

	return () => git(remote, 'branch', '--list', 'agents/*').trim();
}

function capture_request() {
	with_remote(
		'if [ "$1" = pr ]; then printf "%s\\0" "$@" > request; fi',
	);

	return () => read('request').split('\0');
}

test('a worktree hand-back uses the masked task heading and changed files, not the full prompt', async () => {
	const reviewed = await agent_branch();
	const request = capture_request();

	const { branches } = checkout(
		{ cwd: repo, checkout: vi.fn() },
		helpers,
		(text) => text.replace('synthetic-secret', '***'),
	);

	const result = await branches!.publish(
		reviewed,
		'Fix synthetic-secret export\r\nPrivate task details',
	);

	expect(result.ok).toBe(true);
	const args = request();
	expect(args[args.indexOf('--title') + 1]).toBe('Fix *** export');
	expect(args[args.indexOf('--body') + 1]).toContain('a.txt');
	expect(args.join(' ')).not.toMatch(
		/synthetic-secret|Private task|changes left|--fill/,
	);
});

test('a sandbox hand-back uses the task instead of the generated commit', async () => {
	const reviewed = await agent_branch();
	git(repo, 'switch', '-q', reviewed.branch);
	git(repo, 'commit', '--amend', '-qm', 'Changes from agent x');
	git(repo, 'switch', '-q', 'main');
	const request = capture_request();

	const result = await publish_branch(
		repo,
		{ ...reviewed, base: undefined },
		helpers,
		'Refresh fixtures',
	);

	expect(result.ok).toBe(true);
	expect(request()).toContain('Refresh fixtures');
});

test('an authored subject wins even when the worktree has leftover edits', async () => {
	const tree = await open_worktree(repo, 'x', helpers);
	writeFileSync(join(tree.root, 'a.txt'), 'changed');
	git(tree.root, 'commit', '-qam', 'Fix export ordering');
	writeFileSync(join(tree.root, 'b.txt'), 'left over');
	const reviewed = await tree.close();
	const request = capture_request();

	const result = await publish_branch(
		repo,
		reviewed,
		helpers,
		'Private task',
	);

	expect(result.ok).toBe(true);
	const args = request();
	expect(args[args.indexOf('--title') + 1]).toBe(
		'Fix export ordering',
	);
	expect(args).toContain('--fill');
	expect(args).not.toContain('Private task');
});

test('publishing pushes the branch and opens a pull request', async () => {
	const reviewed = await agent_branch();

	const pushed = with_remote(
		'git rev-parse --verify agents/x >/dev/null || exit 1; echo https://example.test/pr/1',
	);

	vi.stubEnv('GIT_DIR', join(data, 'remote.git'));

	const result = await publish_branch(repo, reviewed, helpers);

	expect(result).toEqual({
		ok: true,
		text: 'https://example.test/pr/1',
	});
	expect(pushed()).toBe('agents/x');
	expect(read('a.txt')).toBe('one\ntwo\nthree\n');
});

test('nothing is pushed when gh cannot reach the repository, or no remote is followed', async () => {
	const reviewed = await agent_branch();

	expect(await publish_branch(repo, reviewed, helpers)).toEqual({
		ok: false,
		reason: 'The current branch follows no remote.',
	});

	const pushed = with_remote('echo not signed in >&2; exit 1');

	expect(await publish_branch(repo, reviewed, helpers)).toEqual({
		ok: false,
		reason: 'not signed in',
	});
	expect(pushed()).toBe('');
});

test('a branch that is gone is refused', async () => {
	const outcome = await merge_branch(
		repo,
		{ branch: 'agents/none' },
		helpers,
	);

	expect(outcome).toEqual({
		ok: false,
		reason: 'The branch agents/none is gone.',
	});
});
