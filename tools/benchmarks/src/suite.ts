import type { EvalCheck, ExpandCase } from '@svarness/eval';
import { dirname, join } from 'node:path';
import * as v from 'valibot';

export const cases_dir = join(import.meta.dirname, '..', 'cases');

const git_setup = [
	['git', 'init', '-q', '-b', 'main'],
	['git', 'add', '-A'],
	[
		'git',
		'-c',
		'user.name=eval',
		'-c',
		'user.email=eval@example.invalid',
		'commit',
		'-q',
		'-m',
		'fixture',
	],
];

const checks = new Map<string, EvalCheck>([
	['tests pass', { name: 'tests pass', argv: ['node', '--test'] }],
	[
		'types check',
		{
			name: 'types check',
			argv: [
				'{bin}/tsc',
				'--noEmit',
				'-p',
				'.',
				'--typeRoots',
				'{bin}/../@types',
			],
		},
	],
	[
		'lint clean',
		{
			name: 'lint clean',
			argv: [
				'{bin}/vp',
				'lint',
				'-c',
				'.oxlintrc.json',
				'--deny-warnings',
				'.',
			],
		},
	],
	[
		'only answer.txt',
		{
			name: 'nothing else changed',
			argv: ['node', '{checks}/changed-files.js', 'answer.txt'],
		},
	],
]);

const benchmark = v.looseObject({
	template: v.optional(v.literal('typescript')),
	setup: v.optional(v.unknown()),
	checks: v.array(v.unknown()),
});

// Leave external --cases directories to the ordinary project case parser.
export const expand_case: ExpandCase = (root, text) => {
	if (dirname(root) !== cases_dir) return;

	const task = v.parse(benchmark, JSON.parse(text));

	return {
		template:
			task.template &&
			join(cases_dir, '..', 'fixtures', task.template),
		input: {
			...task,
			setup: task.setup === 'git' ? git_setup : task.setup,
			checks: task.checks.map((check) =>
				v.is(v.string(), check)
					? (checks.get(check) ?? check)
					: check,
			),
		},
	};
};
