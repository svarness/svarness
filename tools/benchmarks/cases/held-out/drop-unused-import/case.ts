import { done, writes } from '@svarness/eval/testing';
import {
	lint_clean,
	tests_pass,
	types_check,
	typescript_fixture,
	unchanged,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		"Change `sale_line` in report.ts to show the sale's amount instead of its date, as `name: amount` with two decimals, like `Bolt: 2.50`. Update its test. Do not change dates.ts.",
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'sale_line shows the amount',
			argv: [
				'node',
				'-e',
				"const { sale_line } = await import(process.cwd() + '/report.ts'); if (sale_line({ name: 'Nut', amount: 12, date: new Date(0) }) !== 'Nut: 12.00') process.exit(1)",
			],
		},
		unchanged('dates.ts untouched', 'dates.ts'),
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'report.ts',
				'export type Sale = { name: string; amount: number; date: Date };\n\nexport function sale_line(sale: Sale): string {\n\treturn `${sale.name}: ${sale.amount.toFixed(2)}`;\n}\n',
			],
			[
				'report.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { sale_line } from './report.ts';\n\ntest('writes a sale line', () => {\n\tassert.equal(sale_line({ name: 'Bolt', amount: 2.5, date: new Date(0) }), 'Bolt: 2.50');\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
