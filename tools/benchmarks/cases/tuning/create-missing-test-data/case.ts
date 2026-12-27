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
		'`node --test` fails. Make it pass. Do not change users.ts or users.test.ts.',
	fixture: typescript_fixture,
	checks: [
		tests_pass,
		unchanged('users.ts untouched', 'users.ts'),
		unchanged('tests untouched', 'users.test.ts'),
		types_check,
		lint_clean,
	],
	solution: [
		writes([
			'data/users.json',
			'[\n\t{ "name": "Ada", "active": true },\n\t{ "name": "Grace", "active": false },\n\t{ "name": "Linus", "active": true }\n]\n',
		]),
		done,
	],
} satisfies Benchmark;
