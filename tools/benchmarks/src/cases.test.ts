import { run_attempt } from '@svarness/eval';
import {
	done,
	scripted_source,
	writes,
} from '@svarness/eval/testing';
import { expect, test } from 'vite-plus/test';
import { cases, named, steps } from './cases.ts';

test('benchmarks have distinct names and checks', () => {
	const names = cases.map(({ item }) => item.name);

	expect(new Set(names).size).toBe(names.length);

	for (const { item } of cases) {
		const checks = item.checks.map((check) => check.name);

		expect(checks.length).toBeGreaterThan(0);
		expect(new Set(checks).size).toBe(checks.length);
	}
});

for (const { item: eval_case, solution } of cases) {
	test(`${eval_case.name}: a correct change passes every check, a bare reply fails the task`, async () => {
		const good = await run_attempt(
			eval_case,
			1,
			scripted_source('script/good', steps(solution)),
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
	const { item, solution } = named('add-function-with-test');

	const record = await run_attempt(
		item,
		2,
		scripted_source('script/good', steps(solution)),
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
		named('rename-across-files').item,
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
