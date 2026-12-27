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
		'Move `format_price` from utils.ts into a new module money.ts and update every import and test. utils.ts must not export it any more. Behaviour must not change.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'money exports it',
			argv: [
				'node',
				'-e',
				"const m = await import(process.cwd() + '/money.ts'); if (m.format_price(1999) !== '$19.99') process.exit(1)",
			],
		},
		{
			name: 'utils no longer has it',
			argv: [
				'node',
				'{checks}/file-text.js',
				'utils.ts',
				'--lacks',
				'format_price',
			],
		},
		{
			name: 'bound stays in utils',
			argv: [
				'node',
				'-e',
				"const m = await import(process.cwd() + '/utils.ts'); if (m.bound(9, 0, 3) !== 3) process.exit(1)",
			],
		},
		{
			name: 'importers resolve',
			argv: [
				'node',
				'-e',
				"await import(process.cwd() + '/cart.ts'); await import(process.cwd() + '/invoice.ts')",
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'money.ts',
				'export function format_price(cents: number): string {\n\treturn `$${(cents / 100).toFixed(2)}`;\n}\n',
			],
			[
				'utils.ts',
				'export function bound(value: number, min: number, max: number): number {\n\treturn Math.min(Math.max(value, min), max);\n}\n',
			],
			[
				'cart.ts',
				"import { format_price } from './money.ts';\nimport { bound } from './utils.ts';\n\nexport function cart_label(count: number, total_cents: number): string {\n\treturn `${bound(count, 0, 99)} items, ${format_price(total_cents)}`;\n}\n",
			],
			[
				'invoice.ts',
				"import { format_price } from './money.ts';\n\nexport function invoice_line(name: string, cents: number): string {\n\treturn `${name}: ${format_price(cents)}`;\n}\n",
			],
			[
				'utils.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { format_price } from './money.ts';\nimport { bound } from './utils.ts';\n\ntest('bounds', () => {\n\tassert.equal(bound(5, 0, 3), 3);\n});\n\ntest('formats a price', () => {\n\tassert.equal(format_price(1999), '$19.99');\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
