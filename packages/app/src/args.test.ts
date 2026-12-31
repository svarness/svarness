import { Conversation } from '@svarness/core';
import { temp_folder } from '@svarness/domain/testing';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { parse_launch, usage } from './args.ts';
import { create_demo, tour } from './demo/index.ts';
import { package_spec } from './extensions/package/spec.ts';

const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		'git',
		[
			'-c',
			'user.name=Test',
			'-c',
			'user.email=test@example.com',
			'-c',
			'commit.gpgsign=false',
			'-c',
			'core.hooksPath=/dev/null',
			...args,
		],
		{ cwd, encoding: 'utf8' },
	).trimEnd();

function launch(line: string) {
	return parse_launch(line.split(' '), '/p');
}

test('live chat accepts an optional workspace and repeated extensions', () => {
	expect(parse_launch([], '/project')).toEqual({
		kind: 'live',
		cwd: '/project',
		approve: undefined,
		extensions: [],
	});
	expect(parse_launch(['--demo'], '/project')).toEqual({
		kind: 'demo',
	});
	expect(parse_launch(['--workspace', 'repo'], '/project')).toEqual({
		kind: 'live',
		cwd: '/project/repo',
		approve: undefined,
		extensions: [],
	});
	expect(launch('-e one.ts --extension two.ts')).toMatchObject({
		extensions: ['one.ts', 'two.ts'],
	});
});

test('a positional prompt starts live chat and -- makes options literal', () => {
	expect(parse_launch(['explain', 'a.ts'], '/p')).toEqual({
		kind: 'live',
		cwd: '/p',
		extensions: [],
		prompt: 'explain a.ts',
	});
	expect(launch('-- --help and -v')).toMatchObject({
		prompt: '--help and -v',
	});
});

test('docs lists pages or searches quoted, unquoted and literal terms', () => {
	expect(launch('docs')).toEqual({
		kind: 'docs',
		input: { page: '' },
	});

	for (const args of [['model settings'], ['model', 'settings']])
		expect(parse_launch(['docs', ...args], '/p')).toEqual({
			kind: 'docs',
			input: { query: 'model settings' },
		});

	expect(launch('docs -- --resume')).toEqual({
		kind: 'docs',
		input: { query: '--resume' },
	});
});

test('docs handles the start script workspace and leaves literal prompts alone', () => {
	expect(
		launch('--workspace repo docs --page sessions#saved-sessions'),
	).toEqual({
		kind: 'docs',
		input: { page: 'sessions#saved-sessions' },
	});
	expect(launch('-- docs --help')).toMatchObject({
		kind: 'live',
		prompt: 'docs --help',
	});
});

test('top-level and docs help show how to read offline documentation', () => {
	expect(usage).toContain('svarness docs --help');

	for (const flag of ['-h', '--help'])
		expect(launch(`docs ${flag}`)).toEqual({
			kind: 'help',
			text: expect.stringContaining(
				'svarness docs --page PAGE[#HEADING]',
			),
		});
});

test.each([
	'docs --page',
	'docs --page settings extra',
	'docs --page settings --page commands',
	'docs --unknown',
])('reports the invalid docs option: %s', (args) => {
	expect(() => launch(args)).toThrow(args.split(' ')[1]);
});

test('package commands default to personal extensions', () => {
	expect(
		launch('install npm:@scope/my-ext@1.2.3-rc.1+build.04'),
	).toEqual({
		kind: 'packages',
		action: 'install',
		cwd: '/p',
		project: false,
		name: '@scope/my-ext',
		version: '1.2.3-rc.1+build.04',
	});
	expect(launch('update')).toStrictEqual({
		kind: 'packages',
		action: 'update',
		cwd: '/p',
		project: false,
	});
});

test.each([
	['install npm:my.ext_2 --project', 'install', 'my.ext_2'],
	['remove --project npm:my-ext', 'remove', 'my-ext'],
	['--project update npm:@scope/name', 'update', '@scope/name'],
	['list --project', 'list', undefined],
])(
	'%s respects the start script workspace and later overrides',
	(args, action, name) => {
		expect(
			launch(`--workspace repo ${args} --workspace sub`),
		).toEqual({
			kind: 'packages',
			action,
			cwd: '/p/repo/sub',
			project: true,
			name,
		});
	},
);

test('package command names can still start literal prompts', () => {
	expect(
		launch('--workspace repo -- install npm:foo --project'),
	).toMatchObject({
		kind: 'live',
		cwd: '/p/repo',
		prompt: 'install npm:foo --project',
	});
	expect(launch('-p list changes')).toMatchObject({
		kind: 'live',
		prompt: 'list changes',
	});
});

test.each([
	'foo',
	'https://example.com/foo',
	'npm:https://example.com/foo',
	'npm:file:foo',
	'npm:../foo',
	'npm:foo/bar',
	'npm:@scope/../foo',
	'npm:@/foo',
	'npm:@scope',
	'npm:@scope/-foo',
	'npm:--prefix',
	'npm:Foo',
	'npm:node_modules',
	'npm:favicon.ico',
	'npm:foo;echo',
	'npm:foo\n',
	`npm:${'a'.repeat(215)}`,
	'npm:alias@npm:foo@1.0.0',
	'npm:foo@',
	'npm:foo@latest',
	'npm:foo@^1.0.0',
	'npm:foo@1.2',
	'npm:foo@01.2.3',
	'npm:foo@1.2.3-01',
	'npm:foo@1.2.3+build..1',
	'npm:foo@1.2.3@4.5.6',
])('rejects invalid registry spec: %s', (spec) => {
	expect(() => package_spec(spec)).toThrow();
});

test('model, thinking and max-cost overrides work with a one-shot prompt', () => {
	expect(
		launch(
			'-p check changes --model provider/org/model --thinking xhigh --max-cost 1.50 --no-session',
		),
	).toMatchObject({
		kind: 'live',
		prompt: 'check changes',
		print: true,
		model: 'provider/org/model',
		thinking: 'xhigh',
		max_cost: 1.5,
		no_session: true,
	});
});

test('print accepts stdin later and either output format implies print', () => {
	expect(launch('--print')).toMatchObject({ print: true });

	for (const mode of ['json', 'text'])
		expect(launch(`--mode ${mode}`)).toMatchObject({
			mode,
			print: true,
		});
});

test('resume opens a picker without an id and can print with one', () => {
	expect(parse_launch(['-r', '--approve'], '/p')).toMatchObject({
		resume: true,
		approve: true,
	});
	expect(
		launch('--resume 123 --model a/b --thinking off -p continue'),
	).toMatchObject({
		resume: '123',
		model: 'a/b',
		thinking: 'off',
		print: true,
		prompt: 'continue',
	});
});

test.each([
	['--version', 'version'],
	['-v', 'version'],
	['--list-models', 'list-models'],
	['--smoke', 'smoke'],
	['--help', 'help'],
])('%s runs without opening chat', (arg, kind) => {
	expect(launch(`--workspace /repo ${arg}`)).toEqual({ kind });
});

test('help describes prompts, print and resume without exposing smoke', () => {
	expect(usage).toContain('[prompt');
	expect(usage).toContain('--mode text|json');
	expect(usage).toContain('--max-cost USD');
	expect(usage).toContain('--resume [id]');
	expect(usage).toContain('install npm:name[@exact-version]');
	expect(usage).toContain('--project');
	expect(usage).not.toContain('--smoke');
});

test.each([
	'--workspace',
	'-e',
	'--model',
	'--thinking',
	'--mode',
	'--max-cost',
])('%s needs a value and cannot consume the next option', (flag) => {
	expect(() => launch(flag)).toThrow('Usage');
	expect(() => launch(`${flag} --print`)).toThrow('Usage');
});

test.each([
	'--ask',
	'--project',
	'--project --help',
	'install',
	'install npm:foo npm:bar',
	'remove --project',
	'remove npm:@scope/foo@1.2.3',
	'update npm:foo@1.2.3',
	'list npm:foo',
	'list --print',
	'--',
	'--model plain',
	'--model provider/',
	'--thinking loud',
	'--mode html',
	'--max-cost 0',
	'--max-cost -1',
	'--max-cost NaN',
	'--max-cost Infinity',
	'--max-cost nope',
	'--no-session --resume abc',
	'-r --no-session',
	'-r -- not-an-id',
	'prompt --resume',
	'--print -r',
	'--resume --mode json',
	'--resume --model a/b',
	'--thinking off -r',
	'--resume abc -r',
	'--demo hello',
	'-p --demo',
	'--version --list-models',
	'--list-models hello',
])('rejects invalid launch: %s', (args) => {
	expect(() => launch(args)).toThrow('Usage');
});

test('--approve and --no-approve decide project trust for the run', () => {
	expect(parse_launch(['--approve'], '/p')).toMatchObject({
		approve: true,
	});
	expect(parse_launch(['--no-approve'], '/p')).toMatchObject({
		approve: false,
	});
	expect(parse_launch([], '/p')).toMatchObject({
		approve: undefined,
	});
	expect(() =>
		parse_launch(['--approve', '--no-approve'], '/p'),
	).toThrow('Usage');
});

async function demo_chat() {
	const demo = await create_demo();
	onTestFinished(demo.cleanup);

	const chat = new Conversation({
		model: demo.model,
		writer: demo.tools.writer,
	});

	onTestFinished(() => chat.dispose());

	const read = (path: string) =>
		readFile(join(demo.cwd, path), 'utf8');

	return { chat, read, welcome: demo.welcome };
}

test('demo setup commits only in its temporary checkout', async () => {
	const other = temp_folder();
	git(other, 'init', '-q');
	await writeFile(join(other, 'pending'), 'not part of the demo');
	vi.stubEnv('GIT_DIR', join(other, '.git'));
	vi.stubEnv('GIT_WORK_TREE', other);
	const demo = await create_demo().finally(() => vi.unstubAllEnvs());
	onTestFinished(demo.cleanup);

	expect(git(demo.cwd, 'ls-tree', '--name-only', 'HEAD')).toContain(
		'greet.ts',
	);
	expect(git(other, 'status', '--porcelain')).toBe('?? pending');
});

test('demo recalls a turn, then edits a real file', async () => {
	const { chat, read } = await demo_chat();
	await chat.send('hello');
	await chat.send('what did I just ask?');
	expect(chat.messages.at(-1)?.text).toBe(
		'Your previous message was: hello',
	);
	await chat.send('fix the greeting');
	const reply = chat.messages.at(-1)!;
	expect(reply.changes?.map((c) => c.status)).toEqual(['applied']);
	expect(reply.check).toBeUndefined();
	expect(await read('greet.ts')).toContain('Hello, ${name}!');
	expect(chat.phase).toBe('idle');
});

test('demo lists the tour on help and tour, and the changelog is over the sidecar limit', async () => {
	const { chat, read, welcome } = await demo_chat();
	expect(welcome).toContain('1. Markdown and components');

	for (const prompt of ['help', 'tour', 'something else']) {
		await chat.send(prompt);
		const text = chat.messages.at(-1)!.text;

		for (const [i, step] of tour.entries())
			expect(text).toContain(`${i + 1}. ${step.title}`);
	}

	await chat.send('make a file called a.md');
	expect(chat.messages.at(-1)!.text).toContain('Created a.md');
	expect((await read('CHANGELOG.md')).length).toBeGreaterThan(40_000);
});

test('--demo and --help combine with the default --workspace from pnpm run start', () => {
	expect(
		parse_launch(['--workspace', '/repo', '--demo'], '/x'),
	).toEqual({
		kind: 'demo',
	});
	expect(parse_launch(['--workspace', '/repo', '-h'], '/x')).toEqual({
		kind: 'help',
	});
	expect(
		parse_launch(
			['--workspace', '/repo', '--workspace', 'sub'],
			'/x',
		),
	).toMatchObject({ cwd: '/repo/sub' });
});

test('eval hands everything after it on, with no UI', () => {
	expect(
		parse_launch(['eval', 'run', '--model', 'a/b'], '/project'),
	).toEqual({ kind: 'eval', args: ['run', '--model', 'a/b'] });
});
