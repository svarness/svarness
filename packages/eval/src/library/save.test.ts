import { Conversation, export_turn } from '@svarness/core';
import type {
	ChatMessage,
	ChatModel,
	FileChange,
} from '@svarness/domain';
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { eval_workspace, fixture_git as git } from '../test/repo.ts';
import { evaluation } from './index.ts';

const { scratch, repo } = await eval_workspace();

const model: ChatModel = { async reply() {} };

const change = (
	before: string | null,
	after: string,
	status: FileChange['status'] = 'applied',
): FileChange => ({ path: 'a.txt', before, after, status });

function session(...turns: [string, FileChange[]][]) {
	const chat = new Conversation({ model });

	chat.restore(
		turns.flatMap(([text, changes]): ChatMessage[] => [
			{ role: 'user', text },
			{ role: 'assistant', text: 'ok', changes },
		]),
	);

	return chat;
}

async function project(commit = true) {
	if (commit) return repo({ 'a.txt': 'old\n' });

	const root = await mkdtemp(join(scratch, 'project-'));
	git(root, 'init', '-q');
	await writeFile(join(root, 'a.txt'), 'old\n');

	return root;
}

function run(
	chat: Conversation,
	root: string,
	turn = 1,
	name = 'fix',
	argv?: string[],
	signal = new AbortController().signal,
) {
	const handle = export_turn(chat, turn, () =>
		signal.throwIfAborted(),
	);

	return evaluation.save(root, handle, name, argv, signal);
}

test('saving a selected turn without a check reconstructs the original file', async () => {
	const root = await project();
	await writeFile(join(root, 'a.txt'), 'two\n');

	const chat = session(
		['first ask', [change('old\n', 'one\n')]],
		['Make it two', [change('one\n', 'two\n')]],
		['just talk', []],
	);

	const saved = await run(chat, root, 2, 'my-session');

	expect(saved).toEqual({
		name: 'my-session',
		dir: join('.svarness', 'evals', 'my-session'),
		turn: 2,
		commit: git(root, 'rev-parse', 'HEAD'),
		patch: true,
		files: 1,
		check: false,
		commands: 0,
		compacted: false,
		images: 0,
		excluded: 0,
		untracked: [],
		outside: [],
	});

	const dir = join(root, '.svarness', 'evals', 'my-session');

	expect(
		JSON.parse(await readFile(join(dir, 'case.json'), 'utf8')),
	).toEqual({
		prompt: 'Make it two',
		base: {
			commit: git(root, 'rev-parse', 'HEAD'),
			patch: 'start.patch',
		},
		setup: [],
		checks: [],
	});

	expect(await readFile(join(dir, 'start.patch'), 'utf8')).toContain(
		'+one',
	);
	expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('two\n');
});

test('an earlier turn uses current HEAD but removes its edits and later writes, not shell changes', async () => {
	const root = await project();

	const chat = session(
		['discussion', []],
		['Fix this', [change('mine\n', 'new\n')]],
		[
			'Follow-up',
			[
				{ ...change(null, 'later\n'), path: 'b.txt' },
				{ ...change('private', 'hidden'), path: '.env' },
			],
		],
	);

	chat.messages[4].compaction = {
		summary: 'summary only',
		turns: 2,
		tokens_before: 200,
		tokens_after: 20,
		created_at: 1,
		files: ['a.txt'],
		skills: [],
		widgets: [],
	};
	chat.messages[5].commands = [
		{
			command: 'private',
			cwd: root,
			output: 'secret',
			status: 'done',
		},
	];
	await writeFile(join(root, 'a.txt'), 'new\n');
	await writeFile(join(root, 'b.txt'), 'later\n');
	await writeFile(join(root, '.gitignore'), '.env\n');
	git(root, 'add', '-A');
	git(root, 'commit', '-qm', 'later');
	await writeFile(join(root, 'shell.txt'), 'shell change\n');

	const saved = await run(chat, root, 2, 'fix', ['node', '--test']);

	const dir = join(root, '.svarness', 'evals', 'fix');
	const json = await readFile(join(dir, 'case.json'), 'utf8');
	const patch = await readFile(join(dir, 'start.patch'), 'utf8');

	expect(JSON.parse(json)).toEqual({
		prompt: 'Fix this',
		base: {
			commit: git(root, 'rev-parse', 'HEAD'),
			patch: 'start.patch',
		},
		setup: [],
		checks: [{ name: 'test', argv: ['node', '--test'] }],
	});
	expect(patch).toContain('+mine');
	expect(patch).toContain('-later');
	expect(patch).toContain('+shell change');
	expect(patch).not.toContain('private');
	expect(saved).toMatchObject({
		check: true,
		commands: 1,
		compacted: true,
		excluded: 1,
		untracked: ['shell.txt'],
	});
	expect(JSON.stringify(saved)).not.toContain('private');
});

test('a saved check keeps its exact argv without running it or returning it', async () => {
	const root = await project();
	const chat = session(['Fix it', [change('old\n', 'new\n')]]);

	const argv = [
		'node',
		'-e',
		'require("node:fs").writeFileSync("ran", "private")',
		'--',
		'--turn',
		'2',
		'--flag=a  b',
		'',
		'$HOME; *',
		'a\\b',
	];

	const saved = await run(chat, root, 1, 'fix-it', argv);
	const dir = join(root, '.svarness', 'evals', 'fix-it');

	const body = JSON.parse(
		await readFile(join(dir, 'case.json'), 'utf8'),
	);

	expect(body.checks).toEqual([{ name: 'test', argv }]);
	expect(JSON.stringify(saved)).not.toContain('private');
	expect(await readdir(root)).not.toContain('ran');
});

test('an interrupted reconstruction leaves no case', async () => {
	const root = await project();
	const chat = session(['Fix it', [change('old', 'new')]]);
	const controller = new AbortController();

	const pending = run(
		chat,
		root,
		1,
		'fix',
		undefined,
		controller.signal,
	);

	controller.abort();
	await expect(pending).rejects.toBe(controller.signal.reason);
	expect(await readdir(root)).not.toContain('.svarness');
});

test('saved cases require a real export, available prior text, a commit and a fresh name', async () => {
	const root = await project();
	const chat = session(['Fix private', [change('a', 'b')]]);
	const plain = join(scratch, 'plain');
	await mkdir(plain);
	await expect(run(chat, plain)).rejects.toThrow(
		'not in a git repository',
	);
	await expect(run(chat, await project(false))).rejects.toThrow(
		'no commits yet',
	);
	await expect(
		run(session(['x', [{ ...change('', ''), omitted: true }]]), root),
	).rejects.toThrow('starting text was not kept');
	const handle = export_turn(chat, 1, () => {});
	expect(JSON.stringify(handle)).not.toContain('private');
	await expect(
		evaluation.save(
			root,
			{ ...handle },
			'fix',
			undefined,
			new AbortController().signal,
		),
	).rejects.toThrow('Invalid turn export');

	for (const argv of [[], [' ', 'private'], ['node', 'private\0']])
		await expect(run(chat, root, 1, 'fix', argv)).rejects.not.toThrow(
			'private',
		);
	await expect(run(chat, root, 1, '../outside')).rejects.toThrow(
		'valid case name',
	);
	expect(await readdir(root)).not.toContain('.svarness');
	await run(chat, root);
	await expect(run(chat, root)).rejects.toThrow('already exists');
});

test('it reports only the untracked files copied into start.patch', async () => {
	const root = await project();
	await writeFile(join(root, 'a.txt'), 'new\n');
	const chat = session(['Change it', [change('old\n', 'new\n')]]);

	expect(await run(chat, root, 1, 'plain')).toMatchObject({
		untracked: [],
		patch: false,
	});

	await writeFile(join(root, '.env'), 'SECRET=1\n');

	expect((await run(chat, root, 1, 'with-env')).untracked).toEqual([
		'.env',
	]);
});
