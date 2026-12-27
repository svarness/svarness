import * as bench from '../../../src/benchmark.ts';

export default {
	prompt:
		'`node --test` fails. Make it pass. Do not change users.ts or users.test.ts.',
	fixture: bench.typescript_fixture,
	checks: [
		bench.tests_pass,
		bench.unchanged('users.ts untouched', 'users.ts'),
		bench.unchanged('tests untouched', 'users.test.ts'),
		...bench.typescript_checks,
	],
	solution: {
		files: {
			'data/users.json':
				'[\n\t{ "name": "Ada", "active": true },\n\t{ "name": "Grace", "active": false },\n\t{ "name": "Linus", "active": true }\n]\n',
		},
	},
} satisfies bench.Benchmark;
