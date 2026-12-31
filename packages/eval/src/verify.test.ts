import {
	eval_workspace,
	fixture_git as git,
	write_files,
} from './test/repo.ts';
import { existsSync } from 'node:fs';
import { mkdtemp, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { EvalCase } from './cases.ts';
import { default_run_options } from './run.ts';
import { says } from './test/cases.ts';
import { verify_cases } from './verify.ts';

const { scratch, repo: create_repo } = await eval_workspace();
const fixture = join(scratch, 'fixture');

await write_files(fixture, { 'input.txt': 'initial' });

const ready: EvalCase = {
	name: 'ready',
	prompt: 'Write the answer.',
	dir: scratch,
	start: { kind: 'fixture', dir: fixture },
	setup: [['touch', 'created']],
	checks: [
		{ name: 'setup ran', argv: ['test', '-f', 'created'] },
		{ name: 'answer exists', argv: ['test', '-f', 'answer.txt'] },
	],
};

test('verification names only checks that fail at the start and warns when all pass', async () => {
	const tmp = await mkdtemp(join(scratch, 'runs-'));

	const cases = [
		ready,
		{
			...ready,
			name: 'already-solved',
			checks: [
				{ name: 'input exists', argv: ['test', '-f', 'input.txt'] },
				{
					name: 'reply is empty',
					argv: [
						'sh',
						'-c',
						'test -f "$SVARNESS_EVAL_REPLY" && test ! -s "$SVARNESS_EVAL_REPLY"',
					],
				},
			],
		},
	];

	expect(
		await verify_cases(cases, { ...default_run_options, tmp }),
	).toBe(
		'ready: fails at start: answer exists\nalready-solved: all checks already pass',
	);
	expect(await readdir(fixture)).toEqual(['input.txt']);
	expect(await readdir(tmp)).toEqual([]);
});

test('setup and command errors are not useful failures and do not stop later cases', async () => {
	const result = await verify_cases(
		[
			{ ...ready, name: 'broken', setup: [['false']] },
			{
				...ready,
				name: 'missing',
				checks: [
					...ready.checks,
					{ name: 'tests', argv: ['./missing-test-command'] },
				],
			},
			ready,
		],
		default_run_options,
	);

	expect(result.split('\n')).toEqual([
		'broken: error: Setup failed: false',
		'missing: error: could not start or finish: tests',
		'ready: fails at start: answer exists',
	]);
});

test.each(['setup', 'check'])(
	'cancelling a running %s rejects and removes the worktree',
	async (stage) => {
		const repo = await create_repo({ 'input.txt': 'start' });
		const tmp = await mkdtemp(join(scratch, 'cancel-'));
		const controller = new AbortController();
		const started = join(repo, 'started');
		const later = join(repo, 'later');

		const wait = [
			'sh',
			'-c',
			'touch "$1" && exec sleep 30',
			'sh',
			started,
		];

		const item: EvalCase = {
			...ready,
			start: { kind: 'base', commit: 'HEAD' },
			setup: stage === 'setup' ? [wait] : [],
			checks: [
				{ name: 'first', argv: stage === 'check' ? wait : ['true'] },
				{ name: 'later', argv: ['touch', later] },
			],
		};

		const result = verify_cases([item], {
			...default_run_options,
			repo,
			tmp,
			signal: controller.signal,
		});

		try {
			await expect.poll(() => existsSync(started)).toBe(true);
		} finally {
			controller.abort();
			await expect(result).rejects.toBe(controller.signal.reason);
		}

		expect(existsSync(later)).toBe(false);
		expect(await readdir(tmp)).toEqual([]);
		expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
	},
);

test('verification checks a patched base and removes the worktree', async () => {
	const repo = await create_repo({ 'input.txt': 'first\n' });
	const patch = join(scratch, 'start.patch');
	await write_files(scratch, {
		'start.patch':
			'--- a/input.txt\n+++ b/input.txt\n@@ -1 +1 @@\n-first\n+saved\n',
	});

	const saved: EvalCase = {
		...ready,
		name: 'saved',
		start: {
			kind: 'base',
			commit: git(repo, 'rev-parse', 'HEAD'),
			patch,
		},
		checks: [says('patch applied', 'input.txt', 'saved')],
	};

	expect(
		await verify_cases([saved], { ...default_run_options, repo }),
	).toBe('saved: all checks already pass');
	expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
});
