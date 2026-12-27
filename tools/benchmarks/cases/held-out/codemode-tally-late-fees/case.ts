import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'Work out the late fees for the orders in orders/ using the rules in policies/late_fees.md, and write the total for all three batches to answer.txt as a whole number of cents with no other text. Do not change any other file.',
	fixture: bench.typescript_fixture,
	setup: bench.git_setup,
	checks: [
		bench.answer_lines('answer is the total fee', '8400'),
		bench.only_changed('answer.txt'),
	],
	solution: { files: { 'answer.txt': '8400\n' } },
} satisfies bench.Benchmark;
