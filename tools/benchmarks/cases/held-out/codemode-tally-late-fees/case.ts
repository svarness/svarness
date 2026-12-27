import { done, writes } from '@svarness/eval/testing';
import {
	git_setup,
	only_changed,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		'Work out the late fees for the orders in orders/ using the rules in policies/late_fees.md, and write the total for all three batches to answer.txt as a whole number of cents with no other text. Do not change any other file.',
	fixture: typescript_fixture,
	setup: git_setup,
	checks: [
		{
			name: 'answer is the total fee',
			argv: ['node', '{checks}/lines-equal.js', 'answer.txt', '8400'],
		},
		only_changed('answer.txt'),
	],
	solution: [writes(['answer.txt', '8400\n']), done],
} satisfies Benchmark;
