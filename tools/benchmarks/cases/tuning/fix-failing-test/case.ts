import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'`node --test` fails in this project. Fix the bug in slug.ts so every test passes. Do not change slug.test.ts.',
	fixture: bench.typescript_fixture,
	checks: [
		bench.tests_pass,
		bench.unchanged('tests unchanged', 'slug.test.ts'),
		...bench.typescript_checks,
	],
	solution: {
		files: {
			'slug.ts':
				"export function slugify(title: string): string {\n\treturn title.trim().toLowerCase().replace(/[^a-z0-9\\s]/g, '').replace(/\\s+/g, '-');\n}\n",
		},
	},
} satisfies bench.Benchmark;
