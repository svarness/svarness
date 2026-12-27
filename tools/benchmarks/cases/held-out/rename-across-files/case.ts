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
		'Rename the function `fetch_user` to `load_user` everywhere it is defined, used or tested in this project. Behaviour must not change.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'old name gone',
			argv: [
				'node',
				'-e',
				"for (const f of ['users.ts', 'greeting.ts', 'users.test.ts']) if (require('node:fs').readFileSync(f, 'utf8').includes('fetch_user')) process.exit(1)",
			],
		},
		{
			name: 'load_user exported',
			argv: [
				'node',
				'-e',
				"const m = await import('./users.ts'); if (m.load_user(1)?.name !== 'Ada' || 'fetch_user' in m) process.exit(1)",
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'users.ts',
				"export type User = { id: number; name: string };\n\nconst users: User[] = [\n\t{ id: 1, name: 'Ada' },\n\t{ id: 2, name: 'Grace' },\n];\n\nexport function load_user(id: number): User | null {\n\treturn users.find((user) => user.id === id) ?? null;\n}\n",
			],
			[
				'greeting.ts',
				"import { load_user } from './users.ts';\n\nexport function greet_user(id: number): string {\n\tconst user = load_user(id);\n\n\treturn user ? `Hello, ${user.name}!` : 'Hello, stranger!';\n}\n",
			],
			[
				'users.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { greet_user } from './greeting.ts';\nimport { load_user } from './users.ts';\n\ntest('finds a user', () => {\n\tassert.equal(load_user(2)?.name, 'Grace');\n});\n\ntest('greets a user', () => {\n\tassert.equal(greet_user(1), 'Hello, Ada!');\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
