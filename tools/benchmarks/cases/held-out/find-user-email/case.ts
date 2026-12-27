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
		"Add an exported function `email_domain(id: number)` to users.ts that returns the domain part of the user's email, the text after the `@`, or null if there is no user with that id. Add tests for it to users.test.ts.",
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		{
			name: 'email_domain behaves',
			argv: [
				'node',
				'-e',
				"const { email_domain } = await import(process.cwd() + '/users.ts'); if (email_domain(1) !== 'analytical.example' || email_domain(2) !== 'navy.example' || email_domain(9) !== null) process.exit(1)",
			],
		},
		{
			name: 'email_domain has tests',
			argv: [
				'node',
				'-e',
				"const t = require('node:fs').readFileSync('users.test.ts', 'utf8'); if (!t.includes('email_domain(')) process.exit(1)",
			],
		},
		types_check,
		lint_clean,
	],
	solution: [
		writes(
			[
				'users.ts',
				"export type User = { id: number; name: string; email: string };\n\nconst users: User[] = [\n\t{ id: 1, name: 'Ada', email: 'ada@analytical.example' },\n\t{ id: 2, name: 'Grace', email: 'grace@navy.example' },\n];\n\nexport function find_user(id: number): User | undefined {\n\treturn users.find((user) => user.id === id);\n}\n\nexport function user_label(id: number): string {\n\tconst user = find_user(id);\n\n\treturn user ? `${user.name} <${user.email}>` : 'unknown user';\n}\n\nexport function email_domain(id: number): string | null {\n\treturn find_user(id)?.email.split('@')[1] ?? null;\n}\n",
			],
			[
				'users.test.ts',
				"import assert from 'node:assert/strict';\nimport { test } from 'node:test';\nimport { email_domain, find_user, user_label } from './users.ts';\n\ntest('finds a user', () => {\n\tassert.equal(find_user(2)?.name, 'Grace');\n});\n\ntest('labels a user', () => {\n\tassert.equal(user_label(1), 'Ada <ada@analytical.example>');\n});\n\ntest('labels a missing user', () => {\n\tassert.equal(user_label(9), 'unknown user');\n});\n\ntest('email_domain finds the domain or null', () => {\n\tassert.equal(email_domain(1), 'analytical.example');\n\tassert.equal(email_domain(9), null);\n});\n",
			],
		),
		done,
	],
} satisfies Benchmark;
