import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { run_all, run_attempt } from './run.ts';
import {
	done,
	scripted_source,
	writes,
	type ScriptStep,
} from './scripted.ts';
import { temp_case } from './test/cases.ts';

const task = await temp_case();

const writer = scripted_source('script/write', [
	writes(['answer.txt', 'new\n']),
	done,
]);

test('runs in a fresh directory and never touches the fixture', async () => {
	if (task.start.kind !== 'fixture')
		throw new Error('Expected a fixture case.');

	const fixture = join(task.start.dir, 'answer.txt');
	const before = await readFile(fixture);
	const root = await mkdtemp(join(tmpdir(), 'eval-root-'));

	try {
		const record = await run_attempt(task, 1, writer, {
			rounds: 5,
			timeout_ms: 60_000,
			tmp: root,
		});

		expect(record.passed).toBe(true);
		expect(await readFile(fixture)).toEqual(before);
		expect(await readdir(root)).toEqual([]);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('each attempt gets its own directory', async () => {
	const root = await mkdtemp(join(tmpdir(), 'eval-root-'));

	try {
		const options = {
			rounds: 5,
			timeout_ms: 60_000,
			tmp: root,
			keep: true,
		};

		await run_attempt(task, 1, writer, options);

		const second = await run_attempt(task, 2, writer, options);

		expect(second.passed).toBe(true);
		expect(await readdir(root)).toHaveLength(2);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
});

test('a turn that throws is recorded, not fatal', async () => {
	const records = await run_all(
		[task],
		[scripted_source('script/down', [{ type: 'throw' }]), writer],
		2,
	);

	expect(records).toHaveLength(4);
	const [down, , good] = records;

	expect(down.error).toBeTruthy();
	expect(down.passed).toBe(false);
	expect(down.rounds).toBe(1);
	expect(down.input_tokens).toBe(0);
	expect(good.error).toBeUndefined();
	expect(good.passed).toBe(true);
});

test('a turn that runs out of rounds ends with an error', async () => {
	const loop = (id: string): ScriptStep => ({
		type: 'calls',
		calls: [
			{
				type: 'toolCall',
				id,
				name: 'read',
				arguments: { path: 'answer.txt' },
			},
		],
	});

	const record = await run_attempt(
		task,
		1,
		scripted_source('script/loop', [
			loop('a'),
			loop('b'),
			loop('c'),
			done,
		]),
		{ rounds: 1, timeout_ms: 60_000 },
	);

	expect(record.error).toContain('round limit');
	expect(record.passed).toBe(false);
});

test('setup commands run in the copy before the turn', async () => {
	const record = await run_attempt(
		{
			...task,
			setup: [['touch', 'made_by_setup']],
			checks: [
				{ name: 'setup ran', argv: ['test', '-f', 'made_by_setup'] },
			],
		},
		1,
		scripted_source('script/bare', [done]),
	);

	expect(record.error).toBeUndefined();
	expect(record.passed).toBe(true);
});

test('a failing setup command is recorded and the checks still run', async () => {
	const record = await run_attempt(
		{
			...task,
			setup: [['false']],
			checks: [{ name: 'runs', argv: ['true'] }],
		},
		1,
		scripted_source('script/bare', [done]),
	);

	expect(record.error).toContain('Setup failed');
	expect(record.rounds).toBe(0);
	expect(record.checks).toEqual([
		{ name: 'runs', passed: true, exit_code: 0 },
	]);
});

test('checks can read the final reply and the case folder', async () => {
	const eval_case = {
		...task,
		checks: [
			{
				name: 'reply says pass',
				argv: [
					'node',
					'{checks}/file-text.js',
					'--reply',
					'--has',
					'all clear',
				],
			},
			{
				name: 'case folder is known',
				argv: ['test', '-f', '{case}/case.json'],
			},
		],
	};

	const said = await run_attempt(
		eval_case,
		1,
		scripted_source('script/says', [
			{ type: 'text', text: 'All clear.' },
		]),
	);

	expect(said.passed).toBe(true);

	const silent = await run_attempt(
		eval_case,
		1,
		scripted_source('script/says', [
			{ type: 'text', text: 'Something else.' },
		]),
	);

	expect(silent.checks.map((check) => check.passed)).toEqual([
		false,
		true,
	]);
});

test('concurrent attempts each give their checks their own reply', async () => {
	const expects = (word: string) => ({
		...task,
		checks: [
			{
				name: 'reply is mine',
				argv: [
					'sh',
					'-c',
					`sleep 0.3; test "$(cat "$SVARNESS_EVAL_REPLY")" = ${word}`,
				],
			},
		],
	});

	const [alpha, beta] = await Promise.all(
		['alpha', 'beta'].map((word) =>
			run_attempt(
				expects(word),
				1,
				scripted_source('script/says', [
					{ type: 'text', text: word },
				]),
			),
		),
	);

	expect(alpha.passed).toBe(true);
	expect(beta.passed).toBe(true);
	expect(process.env.SVARNESS_EVAL_REPLY).toBeUndefined();
});
