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
		'`node --test` fails in this project. Fix the bug in slug.ts so every test passes. Do not change slug.test.ts.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		unchanged('tests unchanged', 'slug.test.ts'),
		types_check,
		lint_clean,
	],
	solution: [
		writes([
			'slug.ts',
			"export function slugify(title: string): string {\n\treturn title.trim().toLowerCase().replace(/[^a-z0-9\\s]/g, '').replace(/\\s+/g, '-');\n}\n",
		]),
		done,
	],
} satisfies Benchmark;
