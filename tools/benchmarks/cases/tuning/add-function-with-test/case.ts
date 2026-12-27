import { done, writes } from '@svarness/eval/testing';
import {
	lint_clean,
	tests_pass,
	types_check,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'Add an exported function `clamp(value, min, max)` to math.ts that returns value limited to the range from min to max. Add tests for it to math.test.ts.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'clamp behaves',
			argv: [
				'node',
				'-e',
				"const { clamp } = await import('./math.ts'); const ok = clamp(5, 0, 3) === 3 && clamp(-1, 0, 3) === 0 && clamp(2, 0, 3) === 2; if (!ok) process.exit(1)",
			],
		},
		{
			name: 'clamp has tests',
			argv: [
				'node',
				'-e',
				"const t = require('node:fs').readFileSync('math.test.ts', 'utf8'); if (!t.includes('clamp(') || t.split('test(').length < 3) process.exit(1)",
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'math.ts',
				'export function sum(numbers: number[]): number {\n\treturn numbers.reduce((total, n) => total + n, 0);\n}\n\nexport function clamp(value: number, min: number, max: number): number {\n\treturn Math.min(Math.max(value, min), max);\n}\n',
			],
			[
				'math.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { clamp, sum } from './math.ts';\n\ntest('sums numbers', () => {\n\tassert.equal(sum([1, 2, 3]), 6);\n});\n\ntest('clamps', () => {\n\tassert.equal(clamp(5, 0, 3), 3);\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
