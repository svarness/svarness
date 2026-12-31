import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { afterAll, expect, test } from 'vite-plus/test';
import { case_schema } from './case-schema.ts';
import { write_case } from './write-case.ts';

const scratch = await mkdtemp(join(tmpdir(), 'svarness-write-case-'));

afterAll(() => rm(scratch, { recursive: true, force: true }));

const check = { name: 'tests', argv: ['pnpm', 'test'] };

test('it writes case.json and start.patch in a new folder', async () => {
	const cases = join(scratch, 'one', 'evals');

	const { dir } = await write_case(
		cases,
		'fix-it',
		{
			prompt: 'Fix it.',
			base: { commit: 'abc123', patch: 'start.patch' },
			checks: [check],
		},
		Buffer.from('patch text'),
	);

	expect(dir).toBe(join(cases, 'fix-it'));
	expect((await readdir(dir)).sort()).toEqual([
		'case.json',
		'start.patch',
	]);
	expect(await readFile(join(dir, 'start.patch'), 'utf8')).toBe(
		'patch text',
	);

	expect(
		v.safeParse(
			case_schema,
			JSON.parse(await readFile(join(dir, 'case.json'), 'utf8')),
		).success,
	).toBe(true);
});

test('a case with no checks is written, and the loader schema rejects it', async () => {
	const { dir } = await write_case(join(scratch, 'two'), 'bare', {
		prompt: 'Do it.',
		base: { commit: 'abc123' },
		checks: [],
	});

	expect(await readdir(dir)).toEqual(['case.json']);

	expect(
		v.safeParse(
			case_schema,
			JSON.parse(await readFile(join(dir, 'case.json'), 'utf8')),
		).success,
	).toBe(false);
});

test('it refuses a name that exists, and keeps what is there', async () => {
	const cases = join(scratch, 'three');
	const body = { prompt: 'A.', checks: [check] };
	await write_case(cases, 'same', body);

	await expect(
		write_case(cases, 'same', { ...body, prompt: 'B.' }),
	).rejects.toThrow('already exists');

	expect(
		JSON.parse(
			await readFile(join(cases, 'same', 'case.json'), 'utf8'),
		).prompt,
	).toBe('A.');
});

test('it refuses a name that is not one lowercase word', async () => {
	for (const name of ['', 'Two Words', '../x', '.hidden', 'a/b'])
		await expect(
			write_case(join(scratch, 'four'), name, {
				prompt: 'A.',
				checks: [check],
			}),
		).rejects.toThrow('not a case name');
});
