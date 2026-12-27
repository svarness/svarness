import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'Which files import config.ts? Write their paths, one per line, relative to the project root, to answer.txt. Do not change any other file.',
	fixture: bench.typescript_fixture,
	setup: bench.git_setup,
	checks: [
		bench.answer_lines(
			'answer lists the importers',
			'app.ts',
			'lib/db.ts',
			'server.ts',
		),
		bench.only_changed('answer.txt'),
		...bench.typescript_checks,
	],
	solution: {
		files: { 'answer.txt': 'app.ts\nlib/db.ts\nserver.ts\n' },
	},
} satisfies bench.Benchmark;
