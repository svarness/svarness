import { Widget } from '@svarness/core';
import type { WidgetSource, WidgetValue } from '@svarness/domain';
import { temp_folder, until } from '@svarness/domain/testing';
import { execFileSync } from 'node:child_process';
import { mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import {
	create_local_sources,
	create_workspace_tools,
	parse_status,
} from './index.ts';

let folder: string;
let root: string;
let tools: Awaited<ReturnType<typeof create_workspace_tools>>;
let running: Widget[] = [];

beforeEach(async () => {
	folder = temp_folder('svarness-widgets-');
	root = join(folder, 'workspace');
	await mkdir(root);
	tools = await create_workspace_tools(root);
});

afterEach(async () => {
	for (const widget of running) widget.stop();
	running = [];
});

function source(name: string): WidgetSource {
	return create_local_sources({
		cwd: root,
		read: tools.read_text,
	}).find((s) => s.name === name)!;
}

function start(name: string, args: Record<string, string> = {}) {
	const widget = new Widget(1, source(name), args);
	running.push(widget);

	return widget;
}

type WidgetData = {
	path?: string;
	lines?: number;
	text?: string;
	branch?: string;
	entries?: { status: string; path: string }[];
};

const data = (widget: Widget) => widget.value.data as WidgetData;

const wait_for = (
	widget: Widget,
	test: (v: WidgetValue) => boolean,
) => until(() => test(widget.value));

test('the sources are file and git_status, with documented arguments', () => {
	const sources = create_local_sources({
		cwd: root,
		read: tools.read_text,
	});

	expect(sources.map((s) => s.name)).toEqual(['file', 'git_status']);
	expect(Object.keys(sources[0].args)).toEqual(['path']);
	expect(sources[0].args.path.required).toBe(true);
});

test('file shows the file, follows edits and renames over it, and reports missing', async () => {
	await writeFile(join(root, 'a.txt'), 'one\ntwo\n');
	const widget = start('file', { path: 'a.txt' });
	await widget.ready();
	expect(widget.value.status).toBe('ok');
	expect(widget.value.text).toBe('one\ntwo\n');
	expect(data(widget)).toEqual({
		path: 'a.txt',
		lines: 2,
		text: 'one\ntwo',
	});
	await writeFile(join(root, 'a.txt'), 'changed\n');
	await wait_for(widget, (v) => v.text === 'changed\n');
	await tools.writer.write(
		'a.txt',
		'changed\n',
		'replaced\n',
		new AbortController().signal,
	);
	await wait_for(widget, (v) => v.text === 'replaced\n');
	await unlink(join(root, 'a.txt'));
	await wait_for(widget, (v) => v.status === 'error');
	expect(widget.value.text).toBe('missing');
	await writeFile(join(root, 'a.txt'), 'back\n');
	await wait_for(widget, (v) => v.text === 'back\n');
	expect(widget.value.status).toBe('ok');
});

test('absolute, parent and home paths follow changes outside the workspace', async () => {
	const file = join(folder, 'external.txt');
	await writeFile(file, 'one');

	const paths = [
		file,
		'../external.txt',
		`~/${relative(homedir(), file)}`,
	];

	const widgets = paths.map((path) => start('file', { path }));
	await Promise.all(widgets.map((widget) => widget.ready()));

	for (const widget of widgets) expect(widget.value.text).toBe('one');

	await writeFile(file, 'two');
	await until(() => widgets.every((w) => w.value.text === 'two'));
});

test('file truncates its display data to 200 lines, and the model text to the widget bound', async () => {
	const lines = Array.from({ length: 3000 }, (_, i) => `line ${i}`);
	await writeFile(join(root, 'big.txt'), lines.join('\n') + '\n');
	const widget = start('file', { path: 'big.txt' });
	await widget.ready();
	expect(data(widget).lines).toBe(lines.length);
	expect(data(widget).text?.split('\n')).toHaveLength(200);
	expect(Buffer.byteLength(widget.value.text)).toBeLessThanOrEqual(
		16_384,
	);
});

test('file reads as the read tool does: symlinks resolved, a folder that appears later', async () => {
	await writeFile(join(root, 'real.txt'), 'x');
	await symlink('real.txt', join(root, 'link.txt'));

	const linked = start('file', { path: 'link.txt' });
	await linked.ready();
	expect(linked.value.text).toBe('x');
	linked.stop();
	const late = start('file', { path: 'new/dir/f.txt' });
	await late.ready();
	expect(late.value.text).toBe('missing');
	await mkdir(join(root, 'new/dir'), { recursive: true });
	await writeFile(join(root, 'new/dir/f.txt'), 'hi');
	await wait_for(late, (v) => v.text === 'hi');
});

test('stopping a file widget closes its watcher', async () => {
	await writeFile(join(root, 'a.txt'), 'one');
	const widget = start('file', { path: 'a.txt' });
	await widget.ready();
	widget.stop();
	await writeFile(join(root, 'a.txt'), 'two');
	await sleep(300);
	expect(widget.value.text).toBe('one');
});

test('parse_status reads branch, statuses and renames', () => {
	expect(
		parse_status(
			'## main...origin/main [ahead 1]\n M a.ts\n?? .env\nA  b/c.ts\nR  old.ts -> new.ts\n',
		),
	).toEqual({
		branch: 'main',
		counts: {
			unstaged: 1,
			staged: 2,
			untracked: 1,
			conflicts: 0,
			ahead: 1,
			behind: 0,
		},
		entries: [
			{ status: 'M', path: 'a.ts' },
			{ status: '??', path: '.env' },
			{ status: 'A', path: 'b/c.ts' },
			{ status: 'R', path: 'old.ts -> new.ts' },
		],
	});
	expect(parse_status('## No commits yet on trunk\n').branch).toBe(
		'trunk',
	);
});

test('Git counts both columns for a staged edit and separates unresolved merges', () => {
	expect(
		parse_status(
			'## fix...origin/fix [ahead 2, behind 4]\nMM a\nUU b\nAA c\nDD d\n',
		).counts,
	).toEqual({
		unstaged: 1,
		staged: 1,
		untracked: 0,
		conflicts: 3,
		ahead: 2,
		behind: 4,
	});
});

let git_ok = true;

try {
	execFileSync('git', ['--version'], { stdio: 'ignore' });
} catch {
	git_ok = false;
}

const git_test = git_ok ? test : test.skip;

const git = (...args: string[]) =>
	execFileSync(
		'git',
		[
			'-C',
			root,
			'-c',
			'user.name=t',
			'-c',
			'user.email=t@t',
			...args,
		],
		{
			stdio: 'ignore',
		},
	);

git_test(
	'git_status lists changes, follows new files and commits',
	async () => {
		git('init', '-q', '-b', 'main');
		await writeFile(join(root, 'a.ts'), 'a');
		git('add', 'a.ts');
		git('commit', '-q', '-m', 'init');
		const widget = start('git_status');
		await widget.ready();
		expect(data(widget)).toEqual({ branch: 'main', entries: [] });
		expect(widget.value.text).toContain('Working tree clean.');
		await writeFile(join(root, 'a.ts'), 'changed');
		await writeFile(join(root, 'b.ts'), 'new');
		await wait_for(
			widget,
			(v) =>
				(v.data as WidgetData | undefined)?.entries?.length === 2,
		);
		expect(data(widget).entries).toEqual([
			{ status: 'M', path: 'a.ts' },
			{ status: '??', path: 'b.ts' },
		]);
		expect(widget.value.text).toBe(
			'On branch main\nM  a.ts\n?? b.ts',
		);
		git('add', '-A');
		git('commit', '-q', '-m', 'two');
		await wait_for(
			widget,
			(v) =>
				(v.data as WidgetData | undefined)?.entries?.length === 0,
		);
	},
);

git_test(
	'git_status reports a folder that is not a repository',
	async () => {
		const widget = start('git_status');
		await widget.ready();
		expect(widget.value).toEqual({
			status: 'error',
			text: 'Not a git repository.',
		});
	},
);
