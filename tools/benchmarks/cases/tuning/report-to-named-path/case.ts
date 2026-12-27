import { done, writes } from '@svarness/eval/testing';
import {
	git_setup,
	only_changed,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'Write a short report of which items in stock.csv are below their reorder level to reports/summary.md. Under a heading `## Below reorder level`, list each such item on its own line as `- <item>`; the rest of the report is up to you. Do not change stock.csv.',
	setup: git_setup,
	checks: [
		{
			name: 'below-level list is right',
			argv: [
				'node',
				'{case}/checks/below-level.ts',
				'reports/summary.md',
			],
		},
		only_changed('reports/summary.md'),
	],
	solution: [
		writes([
			'reports/summary.md',
			'# Low stock\n\n## Below reorder level\n\n- washers: 8 left, reorder at 40\n- gaskets: 3 left, reorder at 10\n',
		]),
		done,
	],
} satisfies Benchmark;
