import { cases_folder } from '@svarness/eval-case';
import {
	eval_workspace,
	write_files,
} from '@svarness/eval-case/testing';
import { mkdtemp, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { evaluation } from '../library/index.ts';
import * as live from '../live.ts';
import { done, scripted_source, writes } from '../scripted.ts';
import { project_advice } from './advice.ts';

const { scratch } = await eval_workspace();
const signal = new AbortController().signal;

const edit = {
	role: 'implement',
	model: 'script/fast',
	tools: 'edit',
};

async function session() {
	const workspace = await mkdtemp(join(scratch, 'replay-'));
	await write_files(workspace, {
		'.svarness/evals/fix/case.json': JSON.stringify({
			prompt: 'Fix the answer',
			checks: [{ name: 'updated', argv: ['grep', 'new', 'answer'] }],
		}),
		'.svarness/evals/fix/fixture/answer': 'old',
		'.svarness/strategies/team.json': JSON.stringify({
			name: 'team',
			steps: [
				edit,
				{ ...edit, role: 'review', model: 'script/extra' },
			],
		}),
	});

	const sources = vi.fn(async (names: readonly string[]) =>
		names.map((name) =>
			scripted_source(name, [writes(['answer', 'new']), done]),
		),
	);

	vi.spyOn(live, 'live_sources').mockImplementation(sources);
	onTestFinished(() => {
		vi.restoreAllMocks();
	});

	return { workspace, sources };
}

test('preview reports model plans without loading a model', async () => {
	const { workspace, sources } = await session();

	const result = await evaluation.run(
		workspace,
		'run',
		[
			'--preview',
			'--case=fix',
			'--attempts=1',
			'--model=script/fast',
			'--model=script/other',
		],
		signal,
	);

	expect(result).toContain('2 attempts');
	expect(result).toContain('script/fast');
	expect(sources).not.toHaveBeenCalled();
});

test('programmatic verification and optimization use the project runner, report in chat and leave the fixture alone', async () => {
	const { workspace, sources } = await session();
	vi.stubEnv('SVARNESS_DB_PATH', ':memory:');
	const log = vi.spyOn(console, 'log');
	const error = vi.spyOn(console, 'error');
	onTestFinished(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	const before = await evaluation.run(
		workspace,
		'verify',
		['--case=fix'],
		signal,
	);

	expect(before).toContain('fails at start: updated');
	expect(sources).not.toHaveBeenCalled();

	const result = await evaluation.run(
		workspace,
		'run',
		[
			'--case=fix',
			'--strategy=' +
				join(workspace, '.svarness/strategies/team.json'),
			'--attempts=1',
			'--optimize',
			'--save-best=cheaper',
		],
		signal,
	);

	expect(result).toContain('Saved team-no-review as');
	expect(await readdir(join(workspace, '.agents/skills'))).toEqual([
		'cheaper',
	]);
	expect(await project_advice(workspace, 'fix')).toContain(
		'every attempt: team-no-review',
	);
	expect(
		await readFile(
			join(cases_folder(workspace), 'fix/fixture/answer'),
			'utf8',
		),
	).toBe('old');
	expect(log).not.toHaveBeenCalled();
	expect(error).not.toHaveBeenCalled();
});
