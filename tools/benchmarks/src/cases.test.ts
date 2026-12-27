import { run_attempt } from '@svarness/eval';
import {
	done,
	scripted_source,
	writes,
} from '@svarness/eval/testing';
import { expect, test } from 'vite-plus/test';
import { cases, named } from './cases.ts';
import { solutions } from './solutions.ts';

function solution(name: string) {
	const steps = solutions.get(name);

	if (!steps) throw new Error(`No solution for ${name}`);

	return steps;
}

test('each benchmark has a reference solution', () => {
	expect(cases.map((item) => item.name).sort()).toEqual(
		[...solutions.keys()].sort(),
	);
});

for (const eval_case of cases) {
	test(`${eval_case.name}: a correct change passes every check, a bare reply fails the task`, async () => {
		const good = await run_attempt(
			eval_case,
			1,
			scripted_source('script/good', solution(eval_case.name)),
		);

		expect(good.error).toBeUndefined();
		expect(good.checks.filter((check) => !check.passed)).toEqual([]);
		expect(good.passed).toBe(true);

		const bare = await run_attempt(
			eval_case,
			1,
			scripted_source('script/bare', [done]),
		);

		expect(bare.passed).toBe(false);
	});
}

test('records rounds, tokens, cost and the check outcomes', async () => {
	const record = await run_attempt(
		named('add-function-with-test'),
		2,
		scripted_source(
			'script/good',
			solution('add-function-with-test'),
		),
	);

	expect(record).toMatchObject({
		case: 'add-function-with-test',
		attempt: 2,
		model: 'script/good',
		passed: true,
		rounds: 2,
		input_tokens: 200,
		output_tokens: 20,
		cache_read_tokens: 6,
		cache_write_tokens: 2,
	});
	expect(record.cost_usd).toBeCloseTo(0.02);
	expect(record.checks.map((check) => check.name)).toEqual([
		'tests pass',
		'clamp behaves',
		'clamp has tests',
		'types check',
		'lint clean',
	]);
});

test('a partial change scores the checks it meets and fails the task', async () => {
	const record = await run_attempt(
		named('rename-across-files'),
		1,
		scripted_source('script/partial', [
			writes([
				'users.ts',
				'export function load_user(id: number) {\n\treturn { id, name: "Ada" };\n}\n',
			]),
			done,
		]),
	);

	const by_name = Object.fromEntries(
		record.checks.map((check) => [check.name, check.passed]),
	);

	expect(by_name).toEqual({
		'tests pass': false,
		'old name gone': false,
		'load_user exported': true,
		'types check': false,
		'lint clean': true,
	});
	expect(record.passed).toBe(false);
});
