import { run_attempt, type EvalCase } from '@svarness/eval';
import {
	done,
	scripted_source,
	writes,
	type ScriptStep,
} from '@svarness/eval/testing';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import { named } from './cases.ts';
import { solutions } from './solutions.ts';

async function outcomes(
	eval_case: EvalCase,
	steps: readonly ScriptStep[],
) {
	const record = await run_attempt(
		eval_case,
		1,
		scripted_source('script/test', steps),
	);

	return Object.fromEntries(
		record.checks.map((check) => [check.name, check.passed]),
	);
}

function changed(
	name: string,
	path: string,
	change: (text: string) => string,
): ScriptStep[] {
	return (solutions.get(name) ?? []).map((step) =>
		step.type === 'calls'
			? {
					type: 'calls',
					calls: step.calls.map((call) =>
						call.type === 'toolCall' && call.arguments.path === path
							? {
									...call,
									arguments: {
										...call.arguments,
										contents: change(
											v.parse(v.string(), call.arguments.contents),
										),
									},
								}
							: call,
					),
				}
			: step,
	);
}

const report = (text: string) =>
	outcomes(named('report-to-named-path'), [
		writes(['reports/summary.md', text]),
		done,
	]);

const below_check = 'below-level list is right';

test('the below section passes whatever else the report says', async () => {
	const text = `# Stock Reorder Summary

| Item | Quantity | Reorder level |
| --- | --- | --- |
| washers | 8 | 40 |
| gaskets | 3 | 10 |

## Below reorder level

- **washers**: 8 of 40
- gaskets (3 of 10)

## Not below reorder level

- bolts (120 vs 50)
- nuts, springs

All other items (bolts, nuts, springs) are above it.
`;

	expect((await report(text))[below_check]).toBe(true);
});

test('a report without the asked-for section fails', async () => {
	const text =
		'# Low stock\n\n- washers: 8 left\n- gaskets: 3 left\n';

	expect((await report(text))[below_check]).toBe(false);
});

test('a below section with a wrong or missing item fails', async () => {
	const extra =
		'## Below reorder level\n\n- washers\n- gaskets\n- nuts\n';

	const missing =
		'## Below reorder level\n\n- washers\n\n## Other\n\n- gaskets\n';

	expect((await report(extra))[below_check]).toBe(false);
	expect((await report(missing))[below_check]).toBe(false);
});

const only_failing = (
	result: Record<string, boolean>,
	name: string,
) =>
	Object.entries(result)
		.filter(([, passed]) => !passed)
		.map(([check]) => check)
		.every((check) => check === name) && result[name] === false;

test('add-shape-variant: tests pass but the label does not handle the new shape', async () => {
	const result = await outcomes(
		named('add-shape-variant'),
		changed('add-shape-variant', 'shapes.ts', (text) =>
			text.replace(
				"\t\tcase 'triangle':\n\t\t\treturn `triangle b=${shape.base} h=${shape.height}`;\n",
				'',
			),
		),
	);

	expect(result['tests pass']).toBe(true);
	expect(only_failing(result, 'types check')).toBe(true);
});

test('find-user-email: tests pass but the index can be undefined', async () => {
	const result = await outcomes(
		named('find-user-email'),
		changed('find-user-email', 'users.ts', (text) =>
			text.replace(
				"\treturn find_user(id)?.email.split('@')[1] ?? null;",
				"\tconst user = find_user(id);\n\n\treturn user ? user.email.split('@')[1] : null;",
			),
		),
	);

	expect(result['tests pass']).toBe(true);
	expect(only_failing(result, 'types check')).toBe(true);
});

test('drop-unused-import: tests pass but the old import is left', async () => {
	const result = await outcomes(
		named('drop-unused-import'),
		changed(
			'drop-unused-import',
			'report.ts',
			(text) => `import { format_date } from './dates.ts';\n${text}`,
		),
	);

	expect(result['tests pass']).toBe(true);
	expect(only_failing(result, 'lint clean')).toBe(true);
});

test('fix-failing-test rejects a weakened assertion or missing test file', async () => {
	const fixture = named('fix-failing-test');
	const path = 'slug.test.ts';

	const original = await readFile(
		join(fixture.dir, 'fixture', path),
		'utf8',
	);

	const check = {
		...fixture,
		checks: fixture.checks.filter(
			({ name }) => name === 'tests unchanged',
		),
	};

	const weakened = original.replace("'a   b'", "'a b'");
	expect(
		await outcomes(check, [writes([path, weakened]), done]),
	).toEqual({
		'tests unchanged': false,
	});
	expect(
		await outcomes({ ...check, setup: [['rm', path]] }, [done]),
	).toEqual({
		'tests unchanged': false,
	});
});

const scratch = (checks: EvalCase['checks']): EvalCase => ({
	...named('fix-failing-test'),
	name: 'scratch',
	setup: [],
	checks,
});

test('{bin} is the repo binaries, usable from a copy with no node_modules', async () => {
	const result = await run_attempt(
		scratch([
			{ name: 'tsc runs', argv: ['{bin}/tsc', '--version'] },
			{
				name: 'no node_modules',
				argv: ['test', '!', '-e', 'node_modules'],
			},
		]),
		1,
		scripted_source('script/bare', [done]),
	);

	expect(result.passed).toBe(true);
});
