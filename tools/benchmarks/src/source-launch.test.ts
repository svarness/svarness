import { results_schema } from '@svarness/eval';
import {
	eval_workspace,
	write_files,
} from '@svarness/eval-case/testing';
import { scripted_source } from '@svarness/eval/testing';
import { open_observability } from '@svarness/observability';
import { open_database } from '@svarness/sqlite';
import {
	copyFile,
	cp,
	mkdir,
	readFile,
	symlink,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import * as v from 'valibot';
import {
	afterAll,
	beforeAll,
	expect,
	test,
	vi,
} from 'vite-plus/test';
import { live_ports, run_argv } from './improve/live.ts';

const { scratch } = await eval_workspace();
const root = resolve(import.meta.dirname, '../../..');
const benchmarks = 'tools/benchmarks';
const pkg = 'packages/eval';
const task = `${benchmarks}/cases/tuning/answer`;

const success = {
	case: 'answer',
	model: 'script/good',
	passed: true,
	rounds: 2,
};

beforeAll(async () => {
	vi.stubEnv('SVARNESS_DB_PATH', ':memory:');
	vi.stubEnv('XDG_CONFIG_HOME', scratch);
	vi.stubEnv('TMPDIR', scratch);
	vi.stubEnv('pnpm_config_offline', 'true');
	await copyFile(
		join(root, 'package.json'),
		join(scratch, 'package.json'),
	);
	await cp(import.meta.dirname, join(scratch, benchmarks, 'src'), {
		recursive: true,
	});

	await cp(join(root, pkg, 'src'), join(scratch, pkg, 'src'), {
		recursive: true,
	});
	await copyFile(
		join(root, pkg, 'package.json'),
		join(scratch, pkg, 'package.json'),
	);

	for (const path of [
		'node_modules',
		`${pkg}/node_modules`,
		`${pkg}/checks`,
	])
		await symlink(join(root, path), join(scratch, path), 'dir');

	const scope = join(
		scratch,
		benchmarks,
		'node_modules',
		'@svarness',
	);

	await mkdir(scope, { recursive: true });
	await symlink(join(scratch, pkg), join(scope, 'eval'), 'dir');

	await write_files(scratch, {
		[`${pkg}/src/live.ts`]: `import { scripted_source, writes, done } from './scripted.ts';
			export const live_sources = names => names.map(name => scripted_source(name,
				name === 'script/down' ? [{ type: 'throw' }] : [writes(['answer.txt', '42']), done]));`,
		[`${task}/fixture/answer.txt`]: '',
		[`${task}/case.ts`]: `export default {
			prompt: 'Write 42 to answer.txt.',
			checks: [{ name: 'answer', argv: ['node', '{checks}/file-text.js','answer.txt','--has','42'] }],
			solution: { files: { 'answer.txt': '42' } },
		};`,
	});
});

afterAll(() => vi.unstubAllEnvs());

test('improve rejects when the executable is missing', async () => {
	await expect(
		run_argv(scratch, [join(scratch, 'missing-command')]),
	).rejects.toMatchObject({ code: 'ENOENT' });
});

test('improve keeps the exit code and last 20,000 characters of output', async () => {
	const result = await run_argv(
		scratch,
		[
			process.execPath,
			'-e',
			"process.stderr.write('x'.repeat(40000) + process.env.SUFFIX); process.exitCode = 7;",
		],
		{ SUFFIX: 'end' },
	);

	expect(result).toEqual({
		code: 7,
		output: 'end'.padStart(20_000, 'x'),
	});
});

test('an external suite uses project JSON without importing case.ts', async () => {
	await write_files(scratch, {
		'project/probe/fixture/input.txt': 'before',
		'project/probe/case.ts':
			"throw new Error('not a built-in benchmark');",
		'project/probe/case.json': JSON.stringify({
			prompt: 'Write the answer.',
			checks: [
				{ name: 'answer exists', argv: ['test', '-f', 'answer.txt'] },
			],
		}),
	});

	const result = await run_argv(
		scratch,
		['pnpm', 'run', 'eval', 'verify', '--cases', 'project'],
		{ PWD: scratch },
	);

	expect(result.code, result.output).toBe(0);
	expect(result.output).toContain(
		'probe: fails at start: answer exists',
	);
}, 15_000);

test('pnpm run eval runs a tool turn and reports provider failures', async () => {
	const out = join(scratch, 'results.json');

	const result = await run_argv(
		scratch,
		[
			'pnpm',
			'run',
			'eval',
			'run',
			'--model',
			success.model,
			'--model',
			'script/down',
			'--attempts',
			'1',
			'--out',
			out,
		],
		{ PWD: scratch },
	);

	expect(result.code, result.output).toBe(0);

	const { runs } = v.parse(
		results_schema,
		JSON.parse(await readFile(out, 'utf8')),
	);

	expect(runs[0].error).toBeUndefined();
	expect(runs[0]).toMatchObject(success);
	expect(runs[1]).toMatchObject({
		model: 'script/down',
		passed: false,
		rounds: 1,
		error: expect.stringContaining('Model request failed'),
	});
	expect(result.output).toContain(runs[1].error!);
}, 15_000);

test('improve runs tool turns with the candidate source CLI', async () => {
	using db = open_database(':memory:');

	const ports = live_ports({
		repo: root,
		store: open_observability(db, { redact: (text) => text }),
		proposer: scripted_source('script/proposer', []),
		eval_run_id: 'test',
		base: 'main',
		log: () => {},
	});

	const { runs } = await ports.run_suite(
		scratch,
		'tuning',
		success.model,
	);

	expect(runs).not.toHaveLength(0);

	for (const run of runs) {
		expect(run.error).toBeUndefined();
		expect(run).toMatchObject(success);
	}
}, 15_000);
