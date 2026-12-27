import {
	cases_folder,
	start_patch,
	write_case,
} from '@svarness/eval-case';
import {
	eval_workspace,
	write_files,
} from '@svarness/eval-case/testing';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { load_cases } from './cases.ts';
import { run_attempt } from './run.ts';
import { done, scripted_source, writes } from './scripted.ts';
import { says } from './test/cases.ts';

const { repo } = await eval_workspace();

test('a case saved from a turn on a dirty tree, in a workspace below the repository root, loads and passes a scripted run', async () => {
	const root = await repo({
		'pkg/answer.txt': 'old\n',
		'pkg/user.txt': 'committed\n',
	});

	const workspace = join(root, 'pkg');
	await write_files(workspace, {
		'user.txt': 'mine\n',
		'draft.txt': 'draft\n',
		'answer.txt': 'new\n',
	});

	const saved = await start_patch(workspace, [
		{ path: 'answer.txt', before: 'old\n' },
	]);

	const cases = cases_folder(workspace);

	await write_case(
		cases,
		'say-new',
		{
			prompt: 'Make answer.txt say new.',
			base: { commit: saved.commit, patch: 'start.patch' },
			checks: [
				says('says new', 'answer.txt', 'new'),
				says('user edit kept', 'user.txt', 'mine'),
				says('draft kept', 'draft.txt', 'draft'),
			],
		},
		saved.patch,
	);

	const [eval_case] = await load_cases(cases);

	const options = {
		rounds: 5,
		timeout_ms: 60_000,
		repo: workspace,
	};

	const good = await run_attempt(
		eval_case!,
		1,
		scripted_source('script/write', [
			writes(['answer.txt', 'new\n']),
			done,
		]),
		options,
	);

	const bare = await run_attempt(
		eval_case!,
		1,
		scripted_source('script/bare', [done]),
		options,
	);

	expect(good.error).toBeUndefined();
	expect(good.passed).toBe(true);
	expect(bare.checks.map((check) => check.passed)).toEqual([
		false,
		true,
		true,
	]);
});

test('a case saved with no check does not load until one is added', async () => {
	const root = await repo({ 'a.txt': 'a\n' });
	const saved = await start_patch(root, []);
	const cases = cases_folder(root);

	await write_case(cases, 'later', {
		prompt: 'Do it.',
		base: { commit: saved.commit },
		checks: [],
	});

	await expect(load_cases(cases)).rejects.toThrow('later/case.json');
});
