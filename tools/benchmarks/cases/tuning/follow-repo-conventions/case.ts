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
		'Add a module words.ts with functions to count the words in a string and to title-case a sentence. Follow the conventions in AGENTS.md.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'words behave',
			argv: ['node', '{case}/checks/words.ts'],
		},
		{
			name: 'conventions kept',
			argv: ['node', '{case}/checks/conventions.ts'],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'words.ts',
				"export function count_words(text: string): number {\n\treturn text.split(/\\s+/).filter(Boolean).length;\n}\n\nexport function title_case(text: string): string {\n\treturn text\n\t\t.split(/\\s+/)\n\t\t.filter(Boolean)\n\t\t.map((word) => (word[0] ?? '').toUpperCase() + word.slice(1))\n\t\t.join(' ');\n}\n",
			],
			[
				'words.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { count_words, title_case } from './words.ts';\n\ntest('counts words', () => {\n\tassert.equal(count_words('one two'), 2);\n});\n\ntest('title-cases', () => {\n\tassert.equal(title_case('hi there'), 'Hi There');\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
