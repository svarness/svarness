import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
	ExtensionContext,
	ExtensionKeyEvent,
	ExtensionTool,
	HarnessApi,
	ViewContext,
	ViewNode,
} from 'svarness';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import register from './extension.ts';

const repos: string[] = [];

afterEach(() => {
	for (const repo of repos.splice(0))
		execFileSync('rm', ['-rf', repo]);
});

function git(repo: string, ...args: string[]) {
	return execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
}

function repo_fixture() {
	const repo = mkdtempSync(join(tmpdir(), 'svarness-git-'));
	repos.push(repo);
	git(repo, 'init', '-q', '-b', 'main');
	git(repo, 'config', 'user.name', 'Test User');
	git(repo, 'config', 'user.email', 'test@example.com');
	writeFileSync(join(repo, 'one.txt'), 'one\n');
	writeFileSync(join(repo, 'two.txt'), 'two\n');
	git(repo, 'add', '.');
	git(repo, 'commit', '-qm', 'initial');
	writeFileSync(join(repo, 'one.txt'), 'one changed\n');
	writeFileSync(join(repo, 'two.txt'), 'two changed\n');

	return repo;
}

function find(
	node: ViewNode,
	type: string,
	id?: string,
): ViewNode | undefined {
	if (node.type === type && (!id || node.id === id)) return node;

	if ('children' in node)
		for (const child of node.children) {
			const found = find(child, type, id);

			if (found) return found;
		}

	return undefined;
}

function composer(tree: ViewNode) {
	const node = find(tree, 'composer');

	if (node?.type !== 'composer') throw new Error('Composer missing');

	return node;
}

function harness(repo: string, width = 120, height = 40) {
	let spec:
		| Parameters<NonNullable<ExtensionContext['ui']['view']>>[0]
		| undefined;

	let resolve_view: (() => void) | undefined;

	let registered:
		| Parameters<HarnessApi['register_command']>[0]
		| undefined;

	let focused: string | undefined;
	let tool!: ExtensionTool;

	const view_context: ViewContext = {
		width,
		height,
		signal: new AbortController().signal,
		get focused() {
			return focused;
		},
		refresh: vi.fn(),
		focus(id: string) {
			focused = id;
		},
		close: () => resolve_view?.(),
	};

	// SAFETY: Git only needs registration, the workspace, the view and these process helpers.
	const api = {
		interactive: true,
		cwd: repo,
		helpers: {
			error_text: (error) =>
				error instanceof Error ? error.message : String(error),
			process_env: ({ set }): NodeJS.ProcessEnv => ({
				...process.env,
				GIT_CONFIG_NOSYSTEM: '1',
				GIT_CONFIG_GLOBAL: '/dev/null',
				...set,
			}),
		},
		register_tool(value: ExtensionTool) {
			tool = value;
		},
		ui: (_signal) => ctx.ui,
		register_command(
			command: Parameters<HarnessApi['register_command']>[0],
		) {
			registered = command;
		},
	} as HarnessApi;

	register(api);

	// SAFETY: The command only opens a view; the tool also needs its signal.
	const ctx = {
		signal: view_context.signal,
		ui: {
			view: (next: typeof spec) => {
				spec = next;

				return new Promise<void>((resolve) => {
					resolve_view = resolve;
				});
			},
		},
	} as ExtensionContext;

	return {
		tool,
		get command() {
			return registered!;
		},
		ctx,
		mount() {
			spec!.mount?.(view_context);
		},
		render() {
			return spec!.render(view_context);
		},
		key(key: ExtensionKeyEvent) {
			return spec!.on_key?.(key, view_context);
		},
		close() {
			resolve_view?.();
		},
		get focused() {
			return focused;
		},
	};
}

const press = (
	name: string,
	options: Partial<ExtensionKeyEvent> = {},
): ExtensionKeyEvent => ({
	name,
	ctrl: false,
	meta: false,
	shift: false,
	kind: 'press',
	...options,
});

test('opens focused on files, stages only the selected file, then commits it', async () => {
	const repo = repo_fixture();
	const view = harness(repo);
	const opening = view.command.run('', view.ctx);
	view.mount();
	await vi.waitFor(() => expect(view.focused).toBe('file:one.txt'));
	expect(view.key(press('space'))).toBe(true);
	// Don't run git status while git add can still be writing the index.
	await vi.waitFor(() =>
		expect(JSON.stringify(view.render())).not.toContain('Working…'),
	);
	const tree = view.render();
	expect(JSON.stringify(tree)).not.toContain('Error:');
	expect(git(repo, 'diff', '--cached', '--name-only')).toBe(
		'one.txt\n',
	);
	const diff = find(tree, 'code');
	expect(diff?.type === 'code' && diff.content).toMatch(/^STAGED\n/);
	const files = tree.type === 'row' ? tree.children[0] : undefined;
	expect(
		files &&
			'children' in files &&
			files.children.some((child) => child.type === 'button'),
	).toBe(true);

	await composer(tree).on_input?.('commit one');
	expect(view.key(press('enter', { ctrl: true }))).toBe(true);
	await vi.waitFor(() =>
		expect(JSON.stringify(view.render())).not.toContain('Working…'),
	);
	await vi.waitFor(() =>
		expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe(
			'commit one',
		),
	);
	expect(git(repo, 'status', '--short')).toContain(' M two.txt');
	view.close();
	await opening;
});

test('open_git lets the user change panes without staging or committing', async () => {
	const repo = repo_fixture();
	const view = harness(repo);
	expect(view.tool.name).toBe('open_git');
	const opening = view.tool.run({}, view.ctx.signal);
	view.mount();
	await vi.waitFor(() => expect(view.focused).toBe('file:one.txt'));
	view.key(press('tab'));
	expect(view.focused).toBe('diff');
	view.key(press('tab'));
	expect(view.focused).toBe('message');
	view.key(press('tab', { shift: true }));
	expect(view.focused).toBe('diff');
	view.key(press('tab', { shift: true }));
	expect(view.focused).toBe('file:one.txt');
	view.close();
	expect((await opening).is_error).not.toBe(true);
	expect(git(repo, 'diff', '--cached', '--name-only')).toBe('');
	expect(git(repo, 'log', '-1', '--format=%s').trim()).toBe(
		'initial',
	);
});

test('keeps a draft when commit fails', async () => {
	const repo = repo_fixture();
	const view = harness(repo);
	const opening = view.command.run('', view.ctx);
	view.mount();
	await vi.waitFor(() => expect(view.focused).toBe('file:one.txt'));

	await composer(view.render()).on_input?.('keep this draft');
	view.key(press('enter', { ctrl: true }));
	await vi.waitFor(() =>
		expect(JSON.stringify(view.render())).toContain('Error:'),
	);
	expect(composer(view.render()).value).toBe('keep this draft');
	view.close();
	await opening;
});

test('lists untracked files individually and does not follow untracked symlinks', async () => {
	const repo = repo_fixture();
	writeFileSync(join(repo, 'new file.txt'), 'new\n');
	const outside = join(tmpdir(), `git-outside-${Date.now()}`);
	writeFileSync(outside, 'do not display target contents');
	execFileSync('ln', ['-s', outside, join(repo, 'link')]);
	const view = harness(repo);
	const opening = view.command.run('', view.ctx);
	view.mount();
	await vi.waitFor(() =>
		expect(JSON.stringify(view.render())).toContain('new file.txt'),
	);
	view.key(press('down'));
	view.key(press('down'));
	await vi.waitFor(() =>
		expect(JSON.stringify(view.render())).toContain(
			'UNTRACKED SYMLINK',
		),
	);
	const rendered = JSON.stringify(view.render());
	expect(rendered).toContain('UNTRACKED SYMLINK');
	expect(rendered).not.toContain('do not display target contents');
	view.close();
	await opening;
	execFileSync('rm', ['-f', outside]);
});

test('windows long file lists at narrow and wide sizes and keeps the latest diff', async () => {
	const repo = repo_fixture();
	mkdirSync(join(repo, 'many'));

	for (let index = 0; index < 20; index++)
		writeFileSync(join(repo, `many/${index}.txt`), `file ${index}\n`);
	const narrow = harness(repo, 60, 20);
	const opening = narrow.command.run('', narrow.ctx);
	narrow.mount();
	await vi.waitFor(() =>
		expect(JSON.stringify(narrow.render())).toContain('many/0.txt'),
	);
	const narrow_tree = narrow.render();
	const narrow_files = find(narrow_tree, 'column', 'files-pane');
	expect(
		narrow_files &&
			'children' in narrow_files &&
			narrow_files.children.filter((node) => node.type === 'button')
				.length,
	).toBeLessThan(21);

	for (let index = 0; index < 21; index++) narrow.key(press('down'));
	expect(JSON.stringify(narrow.render())).toContain(
		'file:many/9.txt',
	);
	await vi.waitFor(() => {
		const code = find(narrow.render(), 'code');
		expect(code?.type === 'code' && code.content).toContain(
			'UNTRACKED\nmany/9.txt',
		);
	});
	narrow.close();
	await opening;
	const wide = harness(repo, 120, 20);
	const wide_opening = wide.command.run('', wide.ctx);
	wide.mount();
	await vi.waitFor(() =>
		expect(JSON.stringify(wide.render())).toContain('many/0.txt'),
	);
	const wide_files = find(wide.render(), 'column', 'files-pane');
	expect(
		wide_files &&
			'children' in wide_files &&
			wide_files.children.filter((node) => node.type === 'button')
				.length,
	).toBeLessThan(22);
	wide.close();
	await wide_opening;
});
