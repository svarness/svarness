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
		'Users say the totals are off by one on the last page of a listing. Find the cause and fix it.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'last page counted',
			argv: ['node', '{case}/checks/last-page.ts'],
		},
		unchanged('unrelated module untouched', 'format.ts'),
		unchanged('unrelated tests untouched', 'format.test.ts'),
		types_check,
		lint_clean,
	],
	solution: [
		writes([
			'paginate.ts',
			'export function page_count(total_items: number, page_size: number): number {\n\treturn Math.ceil(total_items / page_size);\n}\n\nexport function page_items<Item>(items: Item[], page: number, page_size: number): Item[] {\n\tconst start = (page - 1) * page_size;\n\n\treturn items.slice(start, start + page_size);\n}\n\nexport function page_totals(total_items: number, page_size: number): number[] {\n\tconst totals: number[] = [];\n\n\tfor (let page = 1; page <= page_count(total_items, page_size); page++)\n\t\ttotals.push(Math.min(page_size, total_items - (page - 1) * page_size));\n\n\treturn totals;\n}\n',
		]),
		done,
	],
} satisfies Benchmark;
