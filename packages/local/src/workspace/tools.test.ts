import { ToolFailure } from '@svarness/core';
import {
	max_output_chars,
	max_script_chars,
	read_page_bytes,
	read_page_lines,
	type ExtraTool,
} from '@svarness/domain';
import { path_exists, temp_folder } from '@svarness/domain/testing';
import { rejects } from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
	chmod,
	link,
	mkdir,
	readFile,
	readdir,
	rm,
	stat,
	symlink,
	writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { beforeEach, expect, test, vi } from 'vite-plus/test';
import { create_workspace_tools, run_check } from '../index.ts';

let root: string,
	parent: string,
	tools: Awaited<ReturnType<typeof create_workspace_tools>>;

const signal = new AbortController().signal;

const read_disk = (path: string) =>
	readFile(join(root, path), 'utf8');

const snapshot = (path: string) =>
	tools.writer.snapshot(path, signal);

const write = (path: string, before: string | null, after: string) =>
	tools.writer.write(path, before, after, signal);

const remove = (path: string, expected: string) =>
	tools.writer.remove(path, expected, signal);

beforeEach(async () => {
	parent = temp_folder('svarness-tools-test-');
	root = join(parent, 'workspace');
	await mkdir(join(root, 'src'), { recursive: true });
	await writeFile(join(root, 'src/hello.txt'), 'hello, 🌍!\n');
	tools = await create_workspace_tools(root);
});

test.each([true, false])(
	'mention discovery is recursive and respects ignores (Git: %s)',
	async (git) => {
		if (git) {
			execFileSync('git', ['init', '-q'], { cwd: root });
			await writeFile(join(root, 'gone'), '');
			execFileSync('git', ['add', 'gone'], { cwd: root });
			await rm(join(root, 'gone'));
		}

		await writeFile(join(root, '.gitignore'), 'ignored/\n');
		await mkdir(join(root, 'ignored'));
		await writeFile(join(root, 'ignored/secret'), '');
		await symlink(parent, join(root, 'outside'));
		const { entries } = await tools.list_files('.', signal);
		expect(entries).toContain('src/hello.txt');
		expect(entries).not.toContain('ignored/secret');
		expect(entries).not.toContain('gone');
		expect(entries.some((p) => p.startsWith('outside/'))).toBe(false);
		expect((await tools.list_files('src/', signal)).entries).toEqual([
			'hello.txt',
		]);
		await expect(
			tools.list_files('outside/', signal),
		).rejects.toThrow();
		await expect(
			tools.list_files('.', AbortSignal.abort()),
		).rejects.toThrow();
		expect(await tools.list('.', signal)).not.toContain('hello.txt');
	},
);

test('direct tools read and list every name, following symlinks', async () => {
	await writeFile(join(root, '.env'), 'fixture');
	await mkdir(join(root, '.git'));
	await writeFile(join(root, '.git/config'), 'git fixture');
	await symlink('src/hello.txt', join(root, 'alias'));
	await symlink('src', join(root, 'linked'));
	await link(join(root, '.env'), join(root, 'twice'));
	execFileSync('mkfifo', [join(root, 'pipe')]);
	expect(await tools.list('.', signal)).toBe(
		'.env\n.git/\nalias\nlinked/\npipe\nsrc/\ntwice',
	);
	expect(await tools.list('src', signal)).toBe('hello.txt');
	expect(await tools.list('linked', signal)).toBe('hello.txt');

	for (const path of ['./src/hello.txt', 'alias', 'linked/hello.txt'])
		expect(await tools.read(path, signal)).toBe('hello, 🌍!\n');

	for (const path of ['.env', 'twice'])
		expect(await tools.read(path, signal)).toBe('fixture');
	expect(await tools.read('.git/config', signal)).toBe('git fixture');

	for (const path of ['pipe', 'src'])
		await rejects(tools.read(path, signal));
	await rejects(tools.list('alias', signal));
});

test('outside reads and listings preserve absolute and home-relative paths', async () => {
	const home = join(parent, 'home');

	await mkdir(join(home, 'docs'), { recursive: true });
	await writeFile(join(home, 'docs/note.txt'), 'note');
	await writeFile(join(parent, 'beside.txt'), 'beside');
	const mine = await create_workspace_tools(root, { home });

	expect(await mine.read('~/docs/note.txt', signal)).toBe('note');
	expect(await mine.list('~/docs', signal)).toBe('note.txt');
	expect(await mine.read('../beside.txt', signal)).toBe('beside');
	expect(await mine.read(join(parent, 'beside.txt'), signal)).toBe(
		'beside',
	);

	for (const given of [
		'~/docs/none.txt',
		join(home, 'docs/none.txt'),
	])
		expect((await failure(mine.read(given, signal))).message).toBe(
			not_found(given),
		);

	expect((await failure(mine.read('~/docs', signal))).message).toBe(
		'~/docs is a directory, not a file. Use list to see its entries.',
	);
});

test('writer creates files and missing folders but never overwrites a file that appeared', async () => {
	expect(await snapshot('./notes.txt')).toBeNull();
	expect(await snapshot('new/dir/a.txt')).toBeNull();
	expect(await write('notes.txt', null, 'first')).toBe('applied');
	expect(await read_disk('notes.txt')).toBe('first');
	expect(await write('notes.txt', null, 'again')).toBe('stale');
	expect(await read_disk('notes.txt')).toBe('first');
	expect(await write('new/dir/a.txt', null, 'nested')).toBe(
		'applied',
	);
	expect(await read_disk('new/dir/a.txt')).toBe('nested');
	expect(
		(await readdir(root)).filter((n) => n.startsWith('.svarness-')),
	).toEqual([]);
});

test('writer replaces only when the file still matches, preserving its mode', async () => {
	const path = 'src/hello.txt';
	await chmod(join(root, path), 0o750);
	const before = await snapshot(path);
	expect(before).toBe('hello, 🌍!\n');
	expect(await write(path, 'not the text', 'x')).toBe('stale');
	expect(await write(path, before, 'updated\n')).toBe('applied');
	expect(await read_disk(path)).toBe('updated\n');
	expect((await stat(join(root, path))).mode & 0o777).toBe(0o750);
	await rm(join(root, path));
	expect(await write(path, 'updated\n', 'x')).toBe('stale');
	expect(await path_exists(join(root, path))).toBe(false);
	expect(await readdir(join(root, 'src'))).toEqual([]);
});

test('writer resolves any file path, through symlinks, and says where the write lands', async () => {
	const { writer } = tools;

	await symlink(parent, join(root, 'outside'));
	await symlink('src/hello.txt', join(root, 'alias'));

	for (const [given, path] of [
		['new/dir/a.txt', 'new/dir/a.txt'],
		['.env', '.env'],
		['..notes', '..notes'],
		['alias', 'src/hello.txt'],
		['outside/escaped', join(parent, 'escaped')],
		['../beside.txt', join(parent, 'beside.txt')],
	])
		expect(await writer.resolve(given, signal)).toEqual({ path });

	for (const path of ['src', 'src/', 'src/..', '.', ''])
		await rejects(writer.resolve(path, signal));
});

test('writer writes dotfiles, hard-linked files and files outside the workspace', async () => {
	expect(await write('.env', null, 'S=1')).toBe('applied');
	await link(join(root, '.env'), join(root, 'twice'));
	expect(await snapshot('twice')).toBe('S=1');
	expect(await write('twice', 'S=1', 'S=2')).toBe('applied');
	expect(await read_disk('twice')).toBe('S=2');

	const outside = join(parent, 'escaped');

	expect(await write(outside, null, 'out')).toBe('applied');
	expect(await readFile(outside, 'utf8')).toBe('out');
	expect(await remove(outside, 'out')).toBe('applied');
	expect(await path_exists(outside)).toBe(false);
});

test('a full UTF-8 snapshot can be edited and restored, but invalid edits leave it intact', async () => {
	const path = 'src/hello.txt';
	const before = await snapshot(path);
	const text = '\ufeffa\0b\t\r\f\x1b\x7f\n' + 'é'.repeat(600_000);
	expect(await write(path, before, text)).toBe('applied');
	expect(await snapshot(path)).toBe(text);

	expect(await tools.read_text(path, signal)).toBe(text);
	expect(await tools.read(path, signal)).toContain(
		'\ufeffa\0b\t\r\f\x1b\x7f\n',
	);
	expect(await write(path, text + 'x', 'stale')).toBe('stale');
	await rejects(write(path, text, '\ud800'), /UTF-8/);
	expect(await snapshot(path)).toBe(text);

	expect(await write(path, text, before!)).toBe('applied');
	expect(await snapshot(path)).toBe(before);
});

test('writer refuses folders and a cancelled write', async () => {
	for (const path of ['src/', 'src/..']) {
		await rejects(snapshot(path));
		await rejects(write(path, null, 'x'));
	}

	await rejects(snapshot('src'));
	await rejects(
		tools.writer.write('a.txt', null, 'x', AbortSignal.abort()),
	);
	expect(await path_exists(join(root, 'a.txt'))).toBe(false);
});

test('check runs argv without a shell and reports exit code and output', async () => {
	const result = await run_check(
		root,
		[
			process.execPath,
			'-e',
			'console.log("hi $HOME"); process.exit(7)',
		],
		signal,
	);

	expect(result).toMatchObject({ exitCode: 7, output: 'hi $HOME\n' });
});

test('odd paths are left to the operating system, and a missing one is named', async () => {
	await rejects(tools.list('', signal));
	await rejects(tools.list('src\0bad', signal));
	expect(await tools.list('../workspace', signal)).toBe('src/');
	expect(await tools.list('src/../src', signal)).toBe('hello.txt');
	await rejects(tools.read('missing', signal), {
		message: /^Not found: missing\./,
	});
	await rejects(tools.read('C:\\temp', signal), {
		message: /^Not found: C:\\temp\./,
	});
});

test('read pages a large file by line, retaining complete UTF-8 lines', async () => {
	const huge = 'x'.repeat(1_048_577);
	const page = 'é'.repeat(read_page_bytes / 2);

	const text =
		'x\n'.repeat(read_page_lines) + `${huge}\n${page}\nlast\n`;

	await writeFile(join(root, 'large'), text);
	const first = await tools.read('large', signal);
	expect(first).toContain(`offset=${read_page_lines + 1}`);

	const read = (offset: number, limit?: number) =>
		tools.read('large', signal, { offset, limit });

	expect(await read(read_page_lines + 1)).toContain('run_command');
	expect(await read(read_page_lines + 2)).toContain(
		`${page}\n\n[Showing`,
	);
	expect(await read(read_page_lines + 3)).toBe('last\n');
	expect(await read(2, 2)).toMatch(/^x\nx\n\n\[.*offset=4/);
	await rejects(read(read_page_lines + 5), /beyond end of file/);
});

test('read_image sniffs bytes without consuming the image header', async () => {
	const image = Buffer.from('GIF89a\0\0');
	await writeFile(join(root, 'picture'), image);

	const detect = (b: Uint8Array) =>
		b[0] === 71 ? 'image/gif' : undefined;

	expect(await tools.read_image('picture', signal, detect)).toEqual({
		mime: 'image/gif',
		data: image.toString('base64'),
	});
	expect(
		await tools.read_image('src/hello.txt', signal, detect),
	).toBeUndefined();
});

test('listing returns the same page as entries and text, with its truncation', async () => {
	await writeFile(join(root, 'line\nbreak'), '');
	const page = await tools.listing('.', signal);

	expect(page.text).toBe(await tools.list('.', signal));
	expect(page.truncated).toBe(false);
	expect(page.entries).toContainEqual({
		name: 'line\nbreak',
		directory: false,
	});
	expect(page.entries).toContainEqual({
		name: 'src',
		directory: true,
	});
	expect(page.entries.at(-1)).toEqual({
		name: 'src',
		directory: true,
	});

	const one = await tools.listing('.', signal, { limit: 1 });
	expect(one.entries).toHaveLength(1);
	expect(one.truncated).toBe(true);
	expect(one.text).toContain('Entry limit 1 reached');

	const last = await tools.listing('.', signal, { limit: 501 });
	expect(last.truncated).toBe(false);
	expect(last.entries.at(-1)).toEqual({
		name: 'src',
		directory: true,
	});
	await rejects(tools.listing('.', AbortSignal.abort()));
});

test('list sorts before the default or requested entry limit and honors cancellation', async () => {
	await Promise.all(
		Array.from({ length: 500 }, (_, i) =>
			writeFile(join(root, `entry${i}`), ''),
		),
	);
	const lines = (await tools.list('.', signal)).split('\n');
	expect(lines.at(-1)).toContain('Entry limit 500 reached');
	expect(lines).not.toContain('src/');
	expect(await tools.list('.', signal, { limit: 1 })).toMatch(
		/^entry0\n\n\[.*limit=2/,
	);
	expect(await tools.list('.', signal, { limit: 501 })).toMatch(
		/entry99\nsrc\/$/,
	);
	expect(
		(await tools.listing('.', signal, { limit: 501 })).truncated,
	).toBe(false);
	expect((await tools.listing('.', signal)).entries.length).toBe(500);
	expect((await tools.listing('.', signal)).truncated).toBe(true);
	await rejects(tools.read('src/hello.txt', AbortSignal.abort()));
	await rejects(tools.list('.', AbortSignal.abort()));
});

test('real QuickJS worker exposes only namespaced read/list, with text output and JSON results', async () => {
	const source = `
		text(await tools.workspace.list({}));
		console.log(await tools.workspace.list({path:'src'}));
		return {text:await tools.workspace.read({path:'src/hello.txt'}),
			namespaces:Object.keys(tools).sort(), workspace:Object.keys(tools.workspace).sort(),
			flat:['read','list'].filter((name) => name in tools),
			host:[typeof process,typeof require,typeof fetch,typeof WebSocket]};`;

	const lines = (await tools.codemode(source, signal)).split('\n');
	expect(lines.slice(0, 2)).toEqual(['src/', 'hello.txt']);

	const result = JSON.parse(lines[2]);
	expect(result.text).toBe('hello, 🌍!\n');
	expect(result.namespaces).toContain('workspace');
	expect(result.workspace).toEqual(['list', 'read']);
	expect(result.flat).toEqual([]);
	expect(result.host).toEqual(Array(4).fill('undefined'));
	await rejects(
		tools.codemode(
			'await tools.workspace.read({path:"missing"})',
			signal,
		),
		{ message: /Not found: missing/ },
	);
	await rejects(
		tools.codemode('await tools.workspace.read(42)', signal),
		{
			message: /tools\.workspace\.read\(\{path:'README\.md'\}\)/,
		},
	);
	await rejects(
		tools.codemode('throw new Error("script failed")', signal),
		{ message: /script failed/ },
	);
});

test('codemode preserves large output for context capture and bounds VM memory', async () => {
	const output = await tools.codemode(
		`return "x".repeat(${max_output_chars + 1})`,
		signal,
	);

	expect(output).toBe('x'.repeat(max_output_chars + 1));

	const allocate =
		'return new ArrayBuffer(32 * 1024 * 1024).byteLength';

	expect(await tools.codemode(allocate, signal)).toBe(
		String(32 * 1024 * 1024),
	);
	await rejects(tools.view_script(allocate, signal));
});

test('views and standalone scripts can follow the file paging hint', async () => {
	await writeFile(
		join(root, 'large'),
		'x\n'.repeat(read_page_lines) + 'tail\nlast',
	);

	const code = `
		const first = await tools.workspace.read({ path: 'large' });
		const offset = Number(first.match(/offset=(\\d+)/)[1]);
		const next = await tools.workspace.read({ path: 'large', offset, limit: 1 });
		const entries = await tools.workspace.list({ limit: 1 });
		return [next, entries];
	`;

	const expected = [
		await tools.read('large', signal, {
			offset: read_page_lines + 1,
			limit: 1,
		}),
		await tools.list('.', signal, { limit: 1 }),
	];

	expect(await tools.view_script(code, signal)).toEqual(expected);
	expect(JSON.parse(await tools.codemode(code, signal))).toEqual(
		expected,
	);
});

test('only views restrict script length and file calls', async () => {
	const batch = `for (let i=0; i<17; i++) await tools.workspace.list({}); return 17`;
	const source = batch.padEnd(max_script_chars + 1);
	expect(await tools.codemode(source, signal)).toBe('17');
	await rejects(tools.view_script(source, signal), {
		message: new RegExp(String(max_script_chars)),
	});
	await rejects(tools.view_script(batch, signal), {
		message: /16 file calls/,
	});
	expect(
		await tools.view_script(
			'return Object.keys(tools.workspace).sort()',
			signal,
		),
	).toEqual(['list', 'read']);
});

test('view scripts return fresh JSON data and reject non-JSON, oversized or failing results', async () => {
	const data = await tools.view_script(
		"const text = await tools.workspace.read({path:'src/hello.txt'}); return {lines: text.split('\\n'), n: 2, ok: true, none: null};",
		signal,
	);

	expect(data).toEqual({
		lines: ['hello, 🌍!', ''],
		n: 2,
		ok: true,
		none: null,
	});
	expect(
		await tools.view_script('return [1/0, new Date(0)]', signal),
	).toEqual([null, '1970-01-01T00:00:00.000Z']);

	for (const [code, message] of [
		['text("only output")', /must return a JSON value/],
		['return () => 1', /must return a JSON value/],
		['return 10n', /BigInt/],
		['return "x".repeat(70000)', /larger than 65536/],
		[
			'let a = []; let b = a; for (let i = 0; i < 40; i++) { b.push([]); b = b[0]; } return a',
			/deeper than 32/,
		],
		[
			'await tools.workspace.read({path:"missing"})',
			/Not found: missing/,
		],
		['while(true){}', /timeout/],
	] as const)
		await rejects(tools.view_script(code, signal), {
			message: message,
		});
});

test('a script waits for a free worker across workspaces, and a running or waiting one can be cancelled', async () => {
	const other = await create_workspace_tools(root);
	const controller = new AbortController();

	const active = [tools, other].map((t) =>
		t.codemode('while(true){}', controller.signal),
	);

	const outcomes = Promise.allSettled(active);
	const next = other.codemode('return 1', signal);
	const stopped = new AbortController();
	const waiting = other.codemode('return 2', stopped.signal);
	stopped.abort(new Error('not needed'));
	await rejects(waiting, { message: 'not needed' });
	await sleep(100);
	controller.abort(new Error('user cancelled'));

	for (const outcome of await outcomes) {
		expect(outcome.status).toBe('rejected');

		if (outcome.status === 'rejected')
			expect(outcome.reason.message).toBe('user cancelled');
	}

	expect(await next).toBe('1');
});

test('waiting scripts still run two at a time', async () => {
	let running = 0;
	let most = 0;

	const slow: ExtraTool = {
		name: 'slow',
		description: '',
		parameters: { type: 'object' },
		async run() {
			most = Math.max(most, ++running);
			await sleep(20);
			running--;

			return { text: '' };
		},
	};

	await Promise.all(
		Array.from({ length: 6 }, () =>
			tools.codemode('await tools.extensions.slow({})', signal, [
				slow,
			]),
		),
	);
	expect(most).toBe(2);
});

test('a script gives up when no worker becomes free, and its place is not lost', async () => {
	const holding = new AbortController();

	const held = Promise.allSettled(
		[1, 2].map(() => tools.codemode('while(true){}', holding.signal)),
	);

	await sleep(100);
	vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

	try {
		const waiting = tools.codemode('return 1', signal);
		const failed = rejects(waiting, { message: /within 60 seconds/ });
		await vi.advanceTimersByTimeAsync(60_000);
		await failed;
	} finally {
		vi.useRealTimers();
	}

	holding.abort();
	await held;
	expect(await tools.codemode('return 2', signal)).toBe('2');
});

test('writer removes a file only while it still holds the expected text', async () => {
	await write('made/a.txt', null, 'one');
	expect(await remove('made/a.txt', 'other')).toBe('stale');
	expect(await read_disk('made/a.txt')).toBe('one');
	expect(await remove('made/a.txt', 'one')).toBe('applied');
	expect(await path_exists(join(root, 'made/a.txt'))).toBe(false);
	expect(await remove('made/a.txt', 'one')).toBe('stale');
	expect(await remove('nowhere/a.txt', 'one')).toBe('stale');
	expect(await path_exists(join(root, 'nowhere'))).toBe(false);
	await rejects(
		tools.writer.remove('made/a.txt', 'one', AbortSignal.abort()),
	);
});

test('writer does not remove a folder or a file whose text differs', async () => {
	await rejects(remove('src/', 'x'));
	await rejects(remove('src', 'x'));
	expect(await remove('src/hello.txt', 'x')).toBe('stale');
	expect(await read_disk('src/hello.txt')).toBe('hello, 🌍!\n');
});

async function failure(run: Promise<unknown>) {
	try {
		await run;
	} catch (error) {
		if (!(error instanceof Error)) throw error;

		return error;
	}

	throw new Error('Expected a failure.');
}

const not_found = (path: string) =>
	`Not found: ${path}. Paths are relative to the workspace root (. is the root), absolute, or start with ~/. Use list on the parent folder to check the name.`;

test('read and list fail with ToolFailure messages written for the model', async () => {
	await writeFile(join(root, 'file.txt'), 'x');

	const cases = [
		[() => tools.read('nope/a.txt', signal), not_found('nope/a.txt')],
		[() => tools.list('nope', signal), not_found('nope')],
		[
			() => tools.read('file.txt/inner', signal),
			not_found('file.txt/inner'),
		],
		[
			() => tools.read('src', signal),
			'src is a directory, not a file. Use list to see its entries.',
		],
		[
			() => tools.list('file.txt', signal),
			'file.txt is not a directory. Use read if it is a file.',
		],
		[
			() => tools.read('', signal),
			'Expected a path relative to the workspace, absolute, or starting with ~/.',
		],
	] as const;

	for (const [run, message] of cases) {
		const error = await failure(run());
		expect(error).toBeInstanceOf(ToolFailure);
		expect(error.message).toBe(message);
	}
});

test('read and list messages carry no stack and no host path the model did not give', async () => {
	for (const run of [
		() => tools.read('missing/deep.txt', signal),
		() => tools.read('src', signal),
		() => tools.list('src/hello.txt', signal),
		() => tools.read('src/hello.txt', signal, { offset: 20 }),
	]) {
		const { message } = await failure(run());
		expect(message).not.toContain(parent);
		expect(message).not.toContain(tmpdir());
		expect(message).not.toMatch(/\n\s+at /);
	}
});

test('other read errors are not ToolFailures, so the model never sees them', async () => {
	await writeFile(join(root, 'binary'), Buffer.from([0xff]));
	execFileSync('mkfifo', [join(root, 'pipe')]);

	for (const name of ['binary', 'pipe'])
		expect(
			await failure(tools.read(name, signal)),
		).not.toBeInstanceOf(ToolFailure);
});
