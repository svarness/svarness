import type { EvalCase, EvalCheck } from '@svarness/eval';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';

export type Benchmark = Pick<EvalCase, 'prompt' | 'checks'> & {
	fixture?: (source: string, target: string) => Promise<void>;
	setup?: EvalCase['setup'];
	solution: { files: Record<string, string> } | { reply: string };
};

export async function typescript_fixture(
	source: string,
	target: string,
) {
	await cp(
		join(import.meta.dirname, '../fixtures/typescript'),
		target,
		{ recursive: true },
	);
	await cp(source, target, { recursive: true });
}

export const git_setup = [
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

export const node = (
	name: string,
	command: string,
	...args: string[]
): EvalCheck => ({
	name,
	argv: ['node', command, ...args],
});

export const assert_js = (name: string, script: string) =>
	node(name, '-e', script);

export const answer_lines = (name: string, ...lines: string[]) =>
	node(name, '{checks}/lines-equal.js', 'answer.txt', ...lines);

export const tests_pass = node('tests pass', '--test');

export const typescript_checks: readonly EvalCheck[] = [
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
];

export const unchanged = (name: string, path: string): EvalCheck => ({
	name,
	argv: ['cmp', '{case}/fixture/' + path, path],
});

export const only_changed = (
	path: string,
	name = 'nothing else changed',
) => node(name, '{checks}/changed-files.js', path);
