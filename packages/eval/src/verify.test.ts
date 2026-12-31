import { existsSync } from 'node:fs';
import { mkdtemp, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import type { EvalCase } from './cases.ts';
import { default_run_options } from './run.ts';
import { says } from './test/cases.ts';
import {
	eval_workspace,
	fixture_git as git,
	write_files,
} from './test/repo.ts';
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
	).toEqual({
		ok: false,
		text: 'ready: fails at start: answer exists\nalready-solved: all checks already pass',
	});
	expect(
		await verify_cases([ready], { ...default_run_options, tmp }),
	).toEqual({
		ok: true,
		text: 'ready: fails at start: answer exists',
	});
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

	expect(result.ok).toBe(false);
	expect(result.text.split('\n')).toEqual([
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
	).toEqual({
		ok: false,
		text: 'saved: all checks already pass',
	});
	expect(git(repo, 'worktree', 'list').split('\n')).toHaveLength(1);
});

test('verification runs solution.patch oracle (pass and fail) and solution.reply.txt oracle', async () => {
	const tmp = await mkdtemp(join(scratch, 'oracle-runs-'));

	const patch_pass_dir = await mkdtemp(join(scratch, 'case-pass-'));
	await write_files(patch_pass_dir, {
		'fixture/input.txt': 'old\n',
		'solution.patch': [
			'diff --git a/input.txt b/input.txt',
			'--- a/input.txt',
			'+++ b/input.txt',
			'@@ -1 +1 @@',
			'-old',
			'+new',
			'diff --git a/nested/answer.txt b/nested/answer.txt',
			'new file mode 100644',
			'--- /dev/null',
			'+++ b/nested/answer.txt',
			'@@ -0,0 +1 @@',
			'+42',
			'',
		].join('\n'),
	});

	const patch_pass: EvalCase = {
		name: 'patch-pass',
		prompt: 'Fix input and write nested/answer.txt.',
		dir: patch_pass_dir,
		start: { kind: 'fixture', dir: join(patch_pass_dir, 'fixture') },
		setup: [],
		checks: [
			says('input updated', 'input.txt', 'new'),
			says('answer written', 'nested/answer.txt', '42'),
		],
	};

	const patch_fail_dir = await mkdtemp(join(scratch, 'case-fail-'));
	await write_files(patch_fail_dir, {
		'fixture/input.txt': 'old\n',
		'solution.patch': [
			'diff --git a/input.txt b/input.txt',
			'--- a/input.txt',
			'+++ b/input.txt',
			'@@ -1 +1 @@',
			'-old',
			'+wrong',
			'',
		].join('\n'),
	});

	const patch_fail: EvalCase = {
		name: 'patch-fail',
		prompt: 'Fix input.',
		dir: patch_fail_dir,
		start: { kind: 'fixture', dir: join(patch_fail_dir, 'fixture') },
		setup: [],
		checks: [says('input updated', 'input.txt', 'new')],
	};

	const reply_dir = await mkdtemp(join(scratch, 'case-reply-'));
	await write_files(reply_dir, {
		'fixture/note.txt': 'hello\n',
		'solution.reply.txt': 'The answer is 42.\n',
	});

	const reply_case: EvalCase = {
		name: 'reply-pass',
		prompt: 'Reply with 42.',
		dir: reply_dir,
		start: { kind: 'fixture', dir: join(reply_dir, 'fixture') },
		setup: [],
		checks: [
			{
				name: 'reply says 42',
				argv: ['sh', '-c', 'grep -q "42" "$SVARNESS_EVAL_REPLY"'],
			},
		],
	};

	expect(
		await verify_cases([patch_pass, reply_case], {
			...default_run_options,
			tmp,
		}),
	).toEqual({
		ok: true,
		text: [
			'patch-pass: ok (fails at start: input updated, answer written)',
			'reply-pass: ok (fails at start: reply says 42)',
		].join('\n'),
	});

	expect(
		await verify_cases([patch_fail], {
			...default_run_options,
			tmp,
		}),
	).toEqual({
		ok: false,
		text: 'patch-fail: oracle failed: input updated',
	});

	expect(await readdir(join(patch_pass_dir, 'fixture'))).toEqual([
		'input.txt',
	]);
	expect(await readdir(tmp)).toEqual([]);
});
