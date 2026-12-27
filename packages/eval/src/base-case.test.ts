import {
	eval_workspace,
	fixture_git as git,
	write_files,
} from '@svarness/eval-case/testing';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { load_cases } from './cases.ts';
import { run_attempt } from './run.ts';
import { done, scripted_source, writes } from './scripted.ts';
import { says as says_in } from './test/cases.ts';

const { scratch, repo: create_repo } = await eval_workspace();

const project = await create_repo({ 'answer.txt': 'old\n' });

const repo = {
	root: project,
	first: git(project, 'rev-parse', 'HEAD'),
};

await writeFile(join(project, 'answer.txt'), 'later\n');

git(project, 'commit', '-qam', 'second');

const says = (text: string) =>
	says_in(`says ${text}`, 'answer.txt', text);

type CaseBody = {
	prompt: string;
	base?: { commit: string; patch?: string };
	setup?: string[][];
	checks?: { name: string; argv: string[] }[];
};

async function cases_dir(
	cases: Record<string, CaseBody>,
	files: Record<string, string> = {},
) {
	const root = await mkdtemp(join(scratch, 'cases-'));

	for (const [name, body] of Object.entries(cases))
		await write_files(root, {
			[`${name}/case.json`]: JSON.stringify(body),
		});
	await write_files(root, files);

	return root;
}

const options = {
	rounds: 5,
	timeout_ms: 60_000,
	repo: repo.root,
};

const writer = (text: string) =>
	scripted_source('script/write', [
		writes(['answer.txt', `${text}\n`]),
		done,
	]);

test('a base case starts from the commit, passes when the model changes the file, fails when it does not', async () => {
	const root = await cases_dir({
		change: {
			prompt: 'Say new.',
			base: { commit: repo.first },
			checks: [says('new'), says('old')],
		},
	});

	const [eval_case] = await load_cases(root);
	const other = await create_repo({ 'answer.txt': 'other' });
	vi.stubEnv('GIT_DIR', join(other, '.git'));

	const good = await run_attempt(
		eval_case!,
		1,
		writer('new'),
		options,
	).finally(() => vi.unstubAllEnvs());

	const bare = await run_attempt(
		eval_case!,
		1,
		scripted_source('script/bare', [done]),
		options,
	);

	expect(good.error).toBeUndefined();

	expect(
		good.checks.map((check) => [check.name, check.passed]),
	).toEqual([
		['says new', true],
		['says old', false],
	]);
	expect(good.passed).toBe(false);
	expect(bare.error).toBeUndefined();
	expect(bare.checks.map((check) => check.passed)).toEqual([
		false,
		true,
	]);
	expect(git(repo.root, 'worktree', 'list').split('\n')).toHaveLength(
		1,
	);
	expect(await readFile(join(repo.root, 'answer.txt'), 'utf8')).toBe(
		'later\n',
	);
});

test('a base case applies its patch before the turn', async () => {
	const root = await cases_dir(
		{
			patched: {
				prompt: 'Leave it.',
				base: { commit: repo.first, patch: 'start.patch' },
				checks: [says('patched')],
			},
		},
		{
			'patched/start.patch':
				'--- a/answer.txt\n+++ b/answer.txt\n@@ -1 +1 @@\n-old\n+patched\n',
		},
	);

	const [eval_case] = await load_cases(root);

	const record = await run_attempt(
		eval_case!,
		1,
		scripted_source('script/bare', [done]),
		options,
	);

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
});

test('a commit the repository lacks fails that case with an error, not the other cases', async () => {
	const root = await cases_dir({
		missing: {
			prompt: 'x',
			base: { commit: '0'.repeat(40) },
			checks: [says('new')],
		},
		present: {
			prompt: 'x',
			base: { commit: repo.first },
			checks: [says('new')],
		},
	});

	const [missing, present] = await load_cases(root);

	const failed = await run_attempt(
		missing!,
		1,
		writer('new'),
		options,
	);

	const passed = await run_attempt(
		present!,
		1,
		writer('new'),
		options,
	);

	expect(failed.error).toContain('Checkout failed');
	expect(failed.passed).toBe(false);
	expect(passed.passed).toBe(true);
});

test('a case with both fixture/ and base, or neither, does not load', async () => {
	const both = await cases_dir(
		{
			both: {
				prompt: 'x',
				base: { commit: repo.first },
				checks: [says('new')],
			},
		},
		{ 'both/fixture/answer.txt': 'old\n' },
	);

	await expect(load_cases(both)).rejects.toThrow(
		'both: has both fixture/ and "base"',
	);

	const neither = await cases_dir({
		neither: { prompt: 'x', checks: [says('new')] },
	});

	await expect(load_cases(neither)).rejects.toThrow(
		'neither: has no fixture/ and no "base"',
	);
});

test('a base commit may not read as a git option', async () => {
	const root = await cases_dir({
		option: {
			prompt: 'x',
			base: { commit: '--detach' },
			checks: [says('new')],
		},
	});

	await expect(load_cases(root)).rejects.toThrow('option/case.json');
});

test('defaults.json setup runs before each case setup', async () => {
	const append = (text: string) => [
		process.execPath,
		'-e',
		`require('node:fs').appendFileSync('order.txt', '${text}\\n')`,
	];

	const root = await cases_dir(
		{
			ordered: {
				prompt: 'x',
				base: { commit: repo.first },
				setup: [append('case')],
				checks: [
					{
						name: 'order',
						argv: [
							process.execPath,
							'-e',
							`process.exit(require('node:fs').readFileSync('order.txt', 'utf8') === 'default\\ncase\\n' ? 0 : 1)`,
						],
					},
				],
			},
		},
		{
			'defaults.json': JSON.stringify({ setup: [append('default')] }),
		},
	);

	const [eval_case] = await load_cases(root);

	expect(eval_case!.setup.map((argv) => argv.at(-1))).toEqual([
		"require('node:fs').appendFileSync('order.txt', 'default\\n')",
		"require('node:fs').appendFileSync('order.txt', 'case\\n')",
	]);

	const record = await run_attempt(
		eval_case!,
		1,
		scripted_source('script/bare', [done]),
		options,
	);

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
});

test('a project in a subfolder of the repository runs its turn, setup and checks in that subfolder', async () => {
	const root = await create_repo({
		'apps/site/answer.txt': 'old\n',
		'top.txt': 'top\n',
	});

	const commit = git(root, 'rev-parse', 'HEAD');

	const cases = await cases_dir({
		sub: {
			prompt: 'Say new.',
			base: { commit },
			setup: [
				[
					process.execPath,
					'-e',
					"require('node:fs').writeFileSync('setup.txt','x')",
				],
			],
			checks: [
				says('new'),
				{
					name: 'set up in the subfolder',
					argv: [
						process.execPath,
						'-e',
						"require('node:fs').statSync('setup.txt')",
					],
				},
				{
					name: 'repository root is above',
					argv: [
						process.execPath,
						'-e',
						"require('node:fs').statSync('../../top.txt')",
					],
				},
			],
		},
	});

	const [eval_case] = await load_cases(cases);

	const record = await run_attempt(eval_case!, 1, writer('new'), {
		...options,
		repo: join(root, 'apps', 'site'),
	});

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
	expect(git(root, 'worktree', 'list').split('\n')).toHaveLength(1);
});
