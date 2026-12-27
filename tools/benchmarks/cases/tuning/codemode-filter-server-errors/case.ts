import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		"Last night's logs for the order service are in logs/. Write the ids of the requests that got a server error (HTTP status 500 or above) to answer.txt, one id per line with no other text and no id twice. Do not change any other file.",
	fixture: bench.typescript_fixture,
	setup: bench.git_setup,
	checks: [
		bench.answer_lines(
			'answer lists the failed requests',
			'8841',
			'9012',
			'9107',
			'9150',
			'9233',
		),
		bench.only_changed('answer.txt'),
	],
	solution: {
		files: { 'answer.txt': '8841\n9012\n9107\n9150\n9233\n' },
	},
} satisfies bench.Benchmark;
