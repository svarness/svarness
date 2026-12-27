import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'Users say the totals are off by one on the last page of a listing. Find the cause and fix it.',
	fixture: bench.typescript_fixture,
	checks: [
		bench.tests_pass,
		bench.node('last page counted', '{case}/checks/last-page.ts'),
		bench.unchanged('unrelated module untouched', 'format.ts'),
		bench.unchanged('unrelated tests untouched', 'format.test.ts'),
		...bench.typescript_checks,
	],
	solution: {
		files: {
			'paginate.ts':
				'export function page_count(total_items: number, page_size: number): number {\n\treturn Math.ceil(total_items / page_size);\n}\n\nexport function page_items<Item>(items: Item[], page: number, page_size: number): Item[] {\n\tconst start = (page - 1) * page_size;\n\n\treturn items.slice(start, start + page_size);\n}\n\nexport function page_totals(total_items: number, page_size: number): number[] {\n\tconst totals: number[] = [];\n\n\tfor (let page = 1; page <= page_count(total_items, page_size); page++)\n\t\ttotals.push(Math.min(page_size, total_items - (page - 1) * page_size));\n\n\treturn totals;\n}\n',
		},
	},
} satisfies bench.Benchmark;
