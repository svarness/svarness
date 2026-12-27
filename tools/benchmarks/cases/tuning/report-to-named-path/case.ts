import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'Write a short report of which items in stock.csv are below their reorder level to reports/summary.md. Under a heading `## Below reorder level`, list each such item on its own line as `- <item>`; the rest of the report is up to you. Do not change stock.csv.',
	setup: bench.git_setup,
	checks: [
		bench.node(
			'below-level list is right',
			'{case}/checks/below-level.ts',
			'reports/summary.md',
		),
		bench.only_changed('reports/summary.md'),
	],
	solution: {
		files: {
			'reports/summary.md':
				'# Low stock\n\n## Below reorder level\n\n- washers: 8 left, reorder at 40\n- gaskets: 3 left, reorder at 10\n',
		},
	},
} satisfies bench.Benchmark;
