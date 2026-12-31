import { posix, win32 } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
	expand_home,
	git_env,
	outside_root,
	process_env,
} from './paths.ts';

test('process environments apply overrides last without changing the source or host Git prompt policy', () => {
	const source = Object.freeze({
		GIT_DIR: 'repo',
		GIT_WORK_TREE: 'tree',
		GIT_COMMON_DIR: 'common',
		GIT_INDEX_FILE: 'index',
		GIT_TERMINAL_PROMPT: '1',
		PATH: '/bin',
	});

	const set = { PATH: '/tools' };
	expect(process_env(source, { base: 'empty', set })).toEqual(set);
	expect(
		process_env(source, { base: 'inherit', unset: ['PATH'], set }),
	).toEqual({ ...source, ...set });
	expect(process_env(source, { base: 'workspace' })).toEqual({
		PATH: '/bin',
		GIT_TERMINAL_PROMPT: '1',
	});
	expect(git_env(source)).toEqual({
		PATH: '/bin',
		GIT_TERMINAL_PROMPT: '0',
	});
});

test.each([
	['~', '/home/me'],
	['~/docs/../note', '/home/me/docs/../note'],
	['~other/note', '~other/note'],
	['docs/~/note', 'docs/~/note'],
])('expands only a leading home segment in %s', (path, expected) => {
	expect(expand_home(path, '/home/me')).toBe(expected);
});

test.each([
	['/work/app', false],
	['/work/app/src', false],
	['/work/app/..notes', false],
	['/work/other', true],
	['/work', true],
] as const)('from /work/app to %s', (path, parent) => {
	for (const paths of [posix, win32]) {
		const rel = paths.relative('/work/app', path);

		expect(outside_root(rel, paths.isAbsolute, paths.sep)).toBe(
			parent,
		);
	}
});

test('absolute paths are outside even without a parent segment', () => {
	const drive = win32.relative('C:/app', 'D:/other');

	expect(outside_root(drive, win32.isAbsolute, win32.sep)).toBe(true);
	expect(outside_root(drive, win32.isAbsolute)).toBe(true);
	expect(outside_root('..\\other', posix.isAbsolute, '/')).toBe(
		false,
	);
});
