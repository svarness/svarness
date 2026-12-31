import {
	chmod,
	mkdir,
	readdir,
	readFile,
	rm,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
	eval_workspace,
	fixture_git as git,
	write_files as put,
} from '../test/repo.ts';
import { start_patch } from './start-patch.ts';

const { scratch, repo } = await eval_workspace();

const in_git = (path: string) =>
	path === '.git' || path.startsWith('.git/');

let count = 0;

async function state(root: string) {
	return {
		index: git(root, 'ls-files', '-s'),
		status: git(root, 'status', '--porcelain', '-uall'),
		tree: await Promise.all(
			(await readdir(root, { recursive: true }))
				.filter((p) => !in_git(p))
				.sort()
				.map(async (p) =>
					readFile(join(root, p), 'utf8').catch(() => 'dir'),
				),
		),
	};
}

async function start_of(root: string, commit: string, patch: Buffer) {
	const tree = join(scratch, `start-${count++}`);
	git(root, 'worktree', 'add', '-q', '--detach', tree, commit);
	const file = join(scratch, `patch-${count++}`);
	await writeFile(file, patch);

	if (patch.length) git(tree, 'apply', file);

	const files: Record<string, string> = {};

	for (const path of (
		await readdir(tree, { recursive: true })
	).sort())
		if (!in_git(path))
			await readFile(join(tree, path), 'utf8').then(
				(text) => (files[path] = text),
				() => undefined,
			);

	return files;
}

test('a clean tree gives the text before the turn and leaves the repository alone', async () => {
	const root = await repo({ 'a.txt': 'one\n', 'b.txt': 'b\n' });
	await put(root, { 'a.txt': 'two\n' });
	const was = await state(root);

	const result = await start_patch(root, [
		{ path: 'a.txt', before: 'one\n' },
	]);

	expect(result.patch.length).toBe(0);
	expect(result.commit).toBe(git(root, 'rev-parse', 'HEAD'));
	expect(await state(root)).toEqual(was);
});

test('a turn started on a dirty tree keeps what differed from HEAD and takes the turn back out', async () => {
	const root = await repo({
		'a.txt': 'a0\n',
		'b.txt': 'b0\n',
		'gone.txt': 'gone\n',
		'run.sh': '#!/bin/sh\n',
		'.gitignore': 'ignored.txt\n',
	});

	await chmod(join(root, 'run.sh'), 0o755);
	git(root, 'commit', '-qam', 'exec');
	await rm(join(root, 'gone.txt'));
	await put(root, {
		'scratch.txt': 'mine\n',
		'ignored.txt': 'no\n',
	});

	const before_a = 'a-dirty\n';
	await put(root, {
		'a.txt': 'a-after\n',
		'new.txt': 'made by the turn\n',
		'b.txt': 'b-after\n',
		'scratch.txt': 'mine\nand more\n',
		'run.sh': '#!/bin/sh\necho hi\n',
	});
	const was = await state(root);

	const result = await start_patch(root, [
		{ path: 'a.txt', before: before_a },
		{ path: 'new.txt', before: null },
		{ path: 'b.txt', before: 'b0\n' },
		{ path: 'scratch.txt', before: 'mine\n' },
		{ path: 'run.sh', before: '#!/bin/sh\n' },
		{ path: 'a.txt', before: 'a-after\n' },
	]);

	expect(await state(root)).toEqual(was);

	const start = await start_of(root, result.commit, result.patch);

	expect(start).toEqual({
		'.gitignore': 'ignored.txt\n',
		'a.txt': before_a,
		'b.txt': 'b0\n',
		'scratch.txt': 'mine\n',
		'run.sh': '#!/bin/sh\n',
	});
	expect(result.files).toBe(3);
});

test('a file that is unchanged by the turn is in the patch as it was', async () => {
	const root = await repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
	await put(root, { 'b.txt': 'user edit\n', 'a.txt': 'turn\n' });

	const result = await start_patch(root, [
		{ path: 'a.txt', before: 'a\n' },
	]);

	expect(await start_of(root, result.commit, result.patch)).toEqual({
		'a.txt': 'a\n',
		'b.txt': 'user edit\n',
	});
});

test('a workspace below the repository root: paths are from the root, and the case folders are left out', async () => {
	const root = await repo({
		'top.txt': 't\n',
		'pkg/src/a.txt': 'a0\n',
	});

	await put(root, {
		'pkg/src/a.txt': 'a1\n',
		'pkg/src/new.txt': 'n\n',
		'pkg/.svarness/evals/earlier/case.json': '{}\n',
		'pkg/notes.txt': 'user note\n',
	});

	const result = await start_patch(join(root, 'pkg'), [
		{ path: 'src/a.txt', before: 'a0\n' },
		{ path: 'src/new.txt', before: null },
		{ path: join(root, 'top.txt'), before: 't\n' },
	]);

	expect(result.outside).toEqual([]);

	expect(await start_of(root, result.commit, result.patch)).toEqual({
		'top.txt': 't\n',
		'pkg/src/a.txt': 'a0\n',
		'pkg/notes.txt': 'user note\n',
	});
	expect(result.patch.toString()).toContain(
		'diff --git a/pkg/notes.txt',
	);
});

test('a path outside the repository is reported and left out', async () => {
	const root = await repo({ 'a.txt': 'a\n' });

	const result = await start_patch(root, [
		{ path: join(scratch, 'elsewhere.txt'), before: null },
	]);

	expect(result.outside).toEqual([join(scratch, 'elsewhere.txt')]);
});

test('a .. prefix reports the change as outside but keeps the current file in the patch', async () => {
	const root = await repo({ '..notes': 'original\n' });
	await put(root, { '..notes': 'after\n' });

	const result = await start_patch(root, [
		{ path: '..notes', before: 'original\n' },
	]);

	expect(result.outside).toEqual(['..notes']);
	expect(await start_of(root, result.commit, result.patch)).toEqual({
		'..notes': 'after\n',
	});
});

test('it refuses outside a git repository', async () => {
	const plain = join(scratch, 'plain');
	await mkdir(plain);

	await expect(start_patch(plain, [])).rejects.toThrow(
		'not in a git repository',
	);
});

test('it refuses a repository with no commits', async () => {
	const empty = join(scratch, 'empty');
	await mkdir(empty);
	git(empty, 'init', '-q');

	await expect(start_patch(empty, [])).rejects.toThrow(
		'no commits yet',
	);
});

test('it refuses a change missing its undo data', async () => {
	const root = await repo({ 'big.txt': 'x\n' });

	await expect(
		start_patch(root, [
			{ path: 'big.txt', before: '', omitted: true },
		]),
	).rejects.toThrow('starting text was not kept');
});

test('untracked files that are not ignored are named; a file the turn created is not', async () => {
	const root = await repo({
		'a.txt': 'a\n',
		'.gitignore': 'skip.txt\n',
	});

	await put(root, {
		'.env': 'SECRET=1\n',
		'skip.txt': 'ignored\n',
		'made.txt': 'by the turn\n',
		'pkg/note.txt': 'n\n',
		'.svarness/evals/x/case.json': '{}\n',
	});

	const result = await start_patch(root, [
		{ path: 'made.txt', before: null },
	]);

	expect(result.untracked.toSorted()).toEqual([
		'.env',
		'pkg/note.txt',
	]);
});

test('recorded writes cannot put ignored secrets or earlier cases back into the patch', async () => {
	const root = await repo({ 'pkg/tracked.txt': 'base\n' });
	const previous = 'pkg/.svarness/evals/other/case.json';
	await put(root, {
		'.gitignore': '*.txt\n',
		'pkg/tracked.txt': 'edited\n',
		'pkg/ignored.txt': 'private\n',
		[previous]: 'case\n',
	});

	const result = await start_patch(join(root, 'pkg'), [
		{ path: 'tracked.txt', before: 'mine\n' },
		{ path: 'ignored.txt', before: 'secret\n' },
		{ path: 'gone.txt', before: 'deleted secret\n' },
		{ path: '.svarness/evals/other/case.json', before: 'earlier\n' },
	]);

	expect(result.excluded).toBe(3);
	expect(await start_of(root, result.commit, result.patch)).toEqual({
		'.gitignore': '*.txt\n',
		'pkg/tracked.txt': 'mine\n',
	});
});

test('an ignored .svarness directory does not block saving the turn', async () => {
	const root = await repo({
		'.gitignore': '.svarness/\n',
		'a.txt': 'old\n',
	});

	await put(root, {
		'.svarness/eval-results/latest.json': 'private\n',
		'a.txt': 'fixed\n',
		'note[1].txt': 'keep\n',
		'staged.txt': 'also keep\n',
	});
	git(root, 'add', 'staged.txt');
	const before = await state(root);

	const result = await start_patch(root, [
		{ path: 'a.txt', before: 'old\n' },
	]);

	expect(await state(root)).toEqual(before);
	expect(result.untracked).toEqual(['note[1].txt']);
	expect(await start_of(root, result.commit, result.patch)).toEqual({
		'.gitignore': '.svarness/\n',
		'a.txt': 'old\n',
		'note[1].txt': 'keep\n',
		'staged.txt': 'also keep\n',
	});
});

test('no untracked files gives an empty list', async () => {
	const root = await repo({ 'a.txt': 'a\n' });

	expect((await start_patch(root, [])).untracked).toEqual([]);
});
