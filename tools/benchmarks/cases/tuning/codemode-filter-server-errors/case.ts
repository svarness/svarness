import { done, writes } from '@svarness/eval/testing';
import {
	git_setup,
	only_changed,
	typescript_fixture,
	type Benchmark,
} from '../../../src/benchmark.ts';

export default {
	prompt:
		"Last night's logs for the order service are in logs/. Write the ids of the requests that got a server error (HTTP status 500 or above) to answer.txt, one id per line with no other text and no id twice. Do not change any other file.",
	fixture: typescript_fixture,
	setup: git_setup,
	checks: [
		{
			name: 'answer lists the failed requests',
			argv: [
				'node',
				'{checks}/lines-equal.js',
				'answer.txt',
				'8841',
				'9012',
				'9107',
				'9150',
				'9233',
			],
		},
		only_changed('answer.txt'),
	],
	solution: [
		writes(['answer.txt', '8841\n9012\n9107\n9150\n9233\n']),
		done,
	],
} satisfies Benchmark;
