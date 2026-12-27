import { done, writes } from '@svarness/eval/testing';
import {
	git_setup,
	lint_clean,
	only_changed,
	types_check,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'Which files import config.ts? Write their paths, one per line, relative to the project root, to answer.txt. Do not change any other file.',
	fixture: typescript_fixture,
	setup: git_setup,
	checks: [
		{
			name: 'answer lists the importers',
			argv: [
				'node',
				'{checks}/lines-equal.js',
				'answer.txt',
				'app.ts',
				'lib/db.ts',
				'server.ts',
			],
		},
		only_changed('answer.txt'),
		types_check,
		lint_clean,
	],
	solution: [
		writes(['answer.txt', 'app.ts\nlib/db.ts\nserver.ts\n']),
		done,
	],
} satisfies Benchmark;
