import type { EvalCase, EvalCheck } from '@svarness/eval';
import type { ScriptStep } from '@svarness/eval/testing';
import { cp } from 'node:fs/promises';
import { join } from 'node:path';

export type Benchmark = Pick<EvalCase, 'prompt' | 'checks'> & {
	fixture?: (source: string, target: string) => Promise<void>;
	setup?: EvalCase['setup'];
	solution: ScriptStep[];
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

export const tests_pass: EvalCheck = {
	name: 'tests pass',
	argv: ['node', '--test'],
};

export const types_check: EvalCheck = {
	name: 'types check',
	argv: [
		'{bin}/tsc',
		'--noEmit',
		'-p',
		'.',
		'--typeRoots',
		'{bin}/../@types',
	],
};

export const lint_clean: EvalCheck = {
	name: 'lint clean',
	argv: [
		'{bin}/vp',
		'lint',
		'-c',
		'.oxlintrc.json',
		'--deny-warnings',
		'.',
	],
};

export const unchanged = (name: string, path: string): EvalCheck => ({
	name,
	argv: ['cmp', '{case}/fixture/' + path, path],
});

export const only_changed = (
	path: string,
	name = 'nothing else changed',
): EvalCheck => ({
	name,
	argv: ['node', '{checks}/changed-files.js', path],
});
