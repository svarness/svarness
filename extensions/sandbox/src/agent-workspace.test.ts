import { rejects } from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vite-plus/test';
import {
	open_sandbox_workspace,
	recover_sandbox,
} from './agent-workspace.ts';
import { sandbox_name } from './setup/workspace.ts';
import { create_offline_test_provider } from './testing/offline-provider.ts';
import {
	git_helpers,
	init_repo,
	put,
	run_git,
} from './testing/repo.ts';

const base = await mkdtemp(join(tmpdir(), 'svarness-agent-sandbox-'));
const repo = join(base, 'repo');
const folder = join(base, 'sandboxes');
const provider = create_offline_test_provider({ folder });
const signal = new AbortController().signal;

const open = (agent: string) =>
	open_sandbox_workspace(repo, provider, agent, git_helpers);

const sandbox_folder = (agent: string) =>
	join(folder, sandbox_name(repo, agent));

const branch_file = (branch: string, path: string) =>
	run_git(repo, ['show', `${branch}:${path}`]);

const refs = async () =>
	(await run_git(repo, ['for-each-ref', '--format=%(refname)']))
		.split('\n')
		.filter(Boolean);

beforeAll(async () => {
	await init_repo(repo);
	await writeFile(join(repo, 'README.md'), 'readme\n');
	await run_git(repo, ['add', 'README.md']);
	await run_git(repo, ['commit', '-q', '-m', 'first']);
});

afterAll(() => rm(base, { recursive: true, force: true }));

test('an agent works in its sandbox, and its changes come back on a branch before it is deleted', async () => {
	const before = await refs();
	const workspace = await open('ada');
	const { adapter } = workspace;

	expect(workspace.branch).toBe('agents/ada');
	expect(workspace.intro).toContain(
		`sandbox at ${adapter.place.root}`,
	);
	expect(workspace.intro).toContain(
		'Relative paths and commands start there',
	);
	expect(workspace.intro).toContain('when you are stopped');
	expect(workspace.intro).toContain(
		`commits come back on ${workspace.branch}`,
	);

	const read = await adapter.read(
		join(adapter.place.root, 'README.md'),
		signal,
	);

	expect(Buffer.from(read).toString()).toBe('readme\n');
	await adapter.write(
		join(adapter.place.root, 'src/new.ts'),
		null,
		Buffer.from('new\n'),
		signal,
	);

	const ran = await adapter.run('echo more >> README.md', {
		on_output() {},
		signal,
	});

	expect(ran.exit_code).toBe(0);

	const result = await workspace.close();

	expect(result).toMatchObject({
		branch: 'agents/ada',
		kept: true,
		commits: 1,
	});
	expect(result.diffstat).toContain('src/new.ts');
	expect(result.diffstat).toContain('README.md');
	expect(await branch_file('agents/ada', 'src/new.ts')).toBe('new\n');
	expect(await branch_file('agents/ada', 'README.md')).toBe(
		'readme\nmore\n',
	);
	expect(existsSync(sandbox_folder('ada'))).toBe(false);
	expect(await refs()).toEqual(
		[...before, 'refs/heads/agents/ada'].sort(),
	);
	expect(await branch_file('main', 'README.md')).toBe('readme\n');
	expect(await workspace.close()).toBe(result);
});

test('reports all commits even when the final tree matches the starting tree', async () => {
	const workspace = await open('undo');
	const cwd = workspace.adapter.place.root;
	await writeFile(join(cwd, 'README.md'), 'change\n');
	await run_git(cwd, ['commit', '-qam', 'Change']);
	await run_git(cwd, ['revert', '--no-edit', 'HEAD']);
	const tip = await run_git(cwd, ['rev-parse', 'HEAD']);
	expect(await workspace.close()).toMatchObject({
		kept: true,
		commits: 2,
		diffstat: '',
	});
	expect(await run_git(repo, ['rev-parse', 'agents/undo'])).toBe(tip);
});

test('a malformed commit fails Git object checks before any branch is published', async () => {
	const workspace = await open('malformed');
	const cwd = workspace.adapter.place.root;
	const tree = (await run_git(cwd, ['write-tree'])).trim();
	const parent = (await run_git(cwd, ['rev-parse', 'HEAD'])).trim();

	const bad = await run_git(
		cwd,
		['hash-object', '-t', 'commit', '--literally', '-w', '--stdin'],
		{
			input: `tree ${tree}\nparent ${parent}\ncommitter Test <test@example.com> 1700000000 +0000\n\nMissing author\n`,
		},
	);

	await run_git(cwd, ['update-ref', 'HEAD', bad.trim()]);
	await rejects(workspace.close(), /fsck|missingAuthor/i);
	expect(await refs()).not.toContain('refs/heads/agents/malformed');
	expect(existsSync(cwd)).toBe(true);
});

test('a copied user file cannot slip into an intermediate commit', async () => {
	const workspace = await open('private');
	const cwd = workspace.adapter.place.root;
	await put(cwd, '.svarness-user/skill.md', 'private skill');
	await put(cwd, 'public', 'first');
	await run_git(cwd, [
		'add',
		'-f',
		'.svarness-user/skill.md',
		'public',
	]);
	await run_git(cwd, ['commit', '-qm', 'First']);
	await run_git(cwd, ['rm', '-q', '.svarness-user/skill.md']);
	await put(cwd, 'public', 'second');
	await run_git(cwd, ['commit', '-qam', 'Second']);
	expect(await workspace.close()).toMatchObject({ commits: 2 });
	expect(
		await run_git(repo, [
			'log',
			'--format=%s',
			'main..agents/private',
			'--',
			'.svarness-user',
		]),
	).toBe('');
	expect(await branch_file('agents/private^', 'public')).toBe(
		'first',
	);
});

test('an image in the sandbox home is readable but leaves no branch', async () => {
	const workspace = await open('bo');
	const data = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';

	await workspace.adapter.run(
		`echo ${data} | base64 -d > ~/pixel.gif`,
		{ timeout_ms: 10_000, signal, on_output: () => {} },
	);

	const home = await workspace.adapter.home(signal);

	const image = await workspace.adapter.read(
		join(home, 'pixel.gif'),
		signal,
	);

	expect(Buffer.from(image).toString('base64')).toBe(data);
	const result = await workspace.close();

	expect(result).toEqual({
		branch: 'agents/bo',
		kept: false,
		commits: 0,
		diffstat: '',
	});
	expect(await refs()).not.toContain('refs/heads/agents/bo');
	expect(existsSync(sandbox_folder('bo'))).toBe(false);
});

test('when the changes cannot come back the sandbox is kept, and clean-up brings them back later', async () => {
	const workspace = await open('cy');

	await workspace.adapter.write(
		join(workspace.adapter.place.root, 'cy.txt'),
		null,
		Buffer.from('cy\n'),
		signal,
	);
	await run_git(repo, ['branch', 'agents/cy', 'main']);

	await rejects(
		workspace.close(),
		/did not come back, so sandbox .*-cy at offline-test is kept/,
	);
	await workspace.close().catch(() => {});
	expect(existsSync(sandbox_folder('cy'))).toBe(true);

	const left = { name: sandbox_name(repo, 'cy'), agent: 'cy' };

	expect(
		await recover_sandbox(repo, provider, left, git_helpers),
	).toMatchObject({
		ok: false,
	});
	expect(existsSync(sandbox_folder('cy'))).toBe(true);

	await run_git(repo, ['branch', '-D', 'agents/cy']);

	expect(
		await recover_sandbox(repo, provider, left, git_helpers),
	).toEqual({
		ok: true,
		branch: 'agents/cy',
	});
	expect(await branch_file('agents/cy', 'cy.txt')).toBe('cy\n');
	expect(existsSync(sandbox_folder('cy'))).toBe(false);
});

test.each(['current', 'legacy'])(
	'recover a %s sandbox without including prior edits to the same file',
	async (version) => {
		const cwd = await mkdtemp(join(base, 'recovery-'));
		await init_repo(cwd);
		const file = join(cwd, 'file');
		await writeFile(file, 'one\ntwo\nthree\n');
		await run_git(cwd, ['add', 'file']);
		await run_git(cwd, ['commit', '-qm', 'starting point']);
		const head = (await run_git(cwd, ['rev-parse', 'HEAD'])).trim();
		await writeFile(file, 'local\ntwo\nthree\n');
		const agent = 'recover';

		const { adapter } = await open_sandbox_workspace(
			cwd,
			provider,
			agent,
			git_helpers,
		);

		await writeFile(
			join(adapter.place.root, 'file'),
			'local\ntwo\nagent\n',
		);
		await run_git(adapter.place.root, [
			'commit',
			'-qam',
			'Edit the third line',
		]);
		await run_git(cwd, ['commit', '-qam', 'new local commit']);
		const name = sandbox_name(cwd, agent);

		if (version === 'legacy')
			await run_git(cwd, [
				'update-ref',
				'-d',
				`refs/svarness/sandbox-heads/${name}`,
			]);

		const result = await recover_sandbox(
			cwd,
			provider,
			{ name, agent },
			git_helpers,
		);

		expect(result).toEqual({ ok: true, branch: 'agents/recover' });
		expect(
			await run_git(cwd, [
				'log',
				'-1',
				'--format=%s',
				'agents/recover',
			]),
		).toBe('Edit the third line\n');
		expect(await run_git(cwd, ['rev-parse', 'agents/recover^'])).toBe(
			head + '\n',
		);
		expect(await run_git(cwd, ['show', 'agents/recover:file'])).toBe(
			'one\ntwo\nagent\n',
		);
	},
);

test('a sandbox with no record of its base is kept by clean-up', async () => {
	const name = sandbox_name(repo, 'dee');

	await provider.open(name);

	expect(
		await recover_sandbox(
			repo,
			provider,
			{ name, agent: 'dee' },
			git_helpers,
		),
	).toMatchObject({
		ok: false,
		error: expect.stringContaining('no record'),
	});
	expect(existsSync(sandbox_folder('dee'))).toBe(true);
});

test('no sandbox opens when the branch exists or an earlier one is left', async () => {
	await run_git(repo, ['branch', 'agents/eve', 'main']);
	await rejects(open('eve'), /The branch agents\/eve already exists/);
	await provider.open(sandbox_name(repo, 'earlier'));
	await rejects(
		open('earlier'),
		/still at offline-test\. \/sandbox clean brings its changes back/,
	);
	expect(existsSync(sandbox_folder('eve'))).toBe(false);
});

test('a name is left or free by the sandbox itself, not by a lagging list', async () => {
	const lagging = {
		...provider,
		list: async () => [{ name: sandbox_name(repo, 'fay') }],
		exists: async (name: string) =>
			name === sandbox_name(repo, 'dee'),
	};

	await rejects(
		open_sandbox_workspace(repo, lagging, 'dee', git_helpers),
		/still at offline-test/,
	);

	const fay = await open_sandbox_workspace(
		repo,
		lagging,
		'fay',
		git_helpers,
	);

	await fay.close();
});

test('the agent is told what its image has, or that it was not probed', async () => {
	const probed = await open_sandbox_workspace(
		repo,
		provider,
		'imgone',
		git_helpers,
		{
			image: {
				name: 'node:22',
				contents: 'Debian. Tools: git, tar.',
			},
		},
	);

	expect(probed.notes.at(-1)).toBe(
		"The sandbox's image node:22 has: Debian. Tools: git, tar. Anything not listed there may be missing.",
	);
	await probed.close();

	const unknown = await open_sandbox_workspace(
		repo,
		provider,
		'imgtwo',
		git_helpers,
		{ image: { name: 'node:20' } },
	);

	expect(unknown.notes.at(-1)).toContain('node:20 was not probed');
	await unknown.close();
});
