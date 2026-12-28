import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
	ExtensionTool,
	ExtensionView,
	HarnessApi,
	ViewContext,
	ViewNode,
} from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import register, {
	create_sqlite_view,
	database_candidates,
} from './extension.ts';

function temp_folder() {
	const folder = mkdtempSync(join(tmpdir(), 'sqlite-explorer-'));

	return {
		folder,
		remove: () => rmSync(folder, { recursive: true, force: true }),
	};
}

function walk(node: ViewNode): ViewNode[] {
	if (
		node.type === 'row' ||
		node.type === 'column' ||
		node.type === 'box' ||
		node.type === 'scroll'
	)
		return [node, ...node.children.flatMap(walk)];

	if (node.type === 'section')
		return [node, ...node.children.flatMap(walk)];

	return [node];
}

function harness(copied: string[]) {
	const refresh = vi.fn();

	const ctx = {
		ui: {
			copy_text: vi.fn(
				async (value: string) => (copied.push(value), true),
			),
		},
	};

	const view_context: ViewContext = {
		width: 100,
		height: 30,
		signal: new AbortController().signal,
		focused: undefined,
		refresh,
		focus: vi.fn(),
		close: vi.fn(),
	};

	return { ctx, view_context, refresh };
}

function database(folder: string, name: string) {
	const path = join(folder, name);
	const db = new DatabaseSync(path);
	db.exec(`
		CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, note TEXT);
		INSERT INTO users (name, note) VALUES ('Ada', NULL), ('Grace', 'compiler');
		CREATE TABLE empty (id INTEGER);
	`);
	db.close();

	return path;
}

test('open_sqlite shows a database picker without running SQL and table clicks reveal the schema', async () => {
	const temp = temp_folder();

	try {
		const path = database(temp.folder, 'sample.db');
		let tool!: ExtensionTool;
		let view!: ExtensionView;
		let command_name: string | undefined;

		// SAFETY: Registration and opening the picker only use these hooks and the workspace.
		register({
			interactive: true,
			cwd: temp.folder,
			register_command(command) {
				command_name = command.name;
			},
			register_tool(value: ExtensionTool) {
				tool = value;
			},
			ui: (_signal) => ({
				view: async (spec: ExtensionView) => {
					view = spec;
				},
			}),
		} as HarnessApi);
		expect(command_name).toBe('sqlite');
		expect(tool.name).toBe('open_sqlite');
		const { view_context } = harness([]);
		await tool.run({ path }, view_context.signal);
		const close = view.mount!(view_context);
		const nodes = () => walk(view.render(view_context));

		function click(label: string) {
			const match = nodes().find(
				(n) => n.type === 'button' && n.label === label,
			);

			if (match?.type !== 'button') throw Error('Missing ' + label);

			return match.on_press();
		}

		await click('sample.db');
		await click('users');
		const field = nodes().find((n) => n.type === 'composer')!;
		expect(field.language).toBe('sql');
		expect(
			nodes().some(
				(n) => n.type === 'text' && n.content.includes('PRIMARY KEY'),
			),
		).toBe(true);
		expect(
			nodes().some(
				(n) => n.type === 'button' && n.label.includes('Ada'),
			),
		).toBe(false);
		await field.on_input?.('SELECT name FROM users');
		await click('empty');
		expect(nodes().find((n) => n.type === 'composer')?.value).toBe(
			'SELECT name FROM users',
		);
		expect(
			nodes().some(
				(n) => n.type === 'text' && n.content.includes('PRIMARY KEY'),
			),
		).toBe(false);
		close?.();
	} finally {
		temp.remove();
	}
});

test('explicit databases outside cwd open, render tables, run SQL and copy a selected row', async () => {
	const cwd = temp_folder();
	const outside = temp_folder();

	try {
		const path = database(outside.folder, 'known.sqlite');
		const copied: string[] = [];
		const { ctx, view_context } = harness(copied);
		const view = create_sqlite_view(cwd.folder, path, ctx);
		const cleanup = view.mount!(view_context);
		let tree = view.render(view_context);
		expect(
			walk(tree).some(
				(node) =>
					node.type === 'button' && node.label === 'known.sqlite',
			),
		).toBe(true);
		expect(
			walk(tree).some(
				(node) => node.type === 'button' && node.label === 'users',
			),
		).toBe(false);

		const database_button = walk(tree).find(
			(node) =>
				node.type === 'button' && node.label === 'known.sqlite',
		);

		if (database_button?.type !== 'button')
			throw new Error('Database button missing');
		await database_button.on_press();
		tree = view.render(view_context);
		expect(
			walk(tree).some(
				(node) => node.type === 'button' && node.label === 'users',
			),
		).toBe(true);

		const editor = () =>
			walk(view.render(view_context)).find(
				(node) => node.type === 'composer',
			);

		const field = editor();
		expect(field?.type).toBe('composer');

		if (field?.type !== 'composer')
			throw new Error('SQL editor missing');
		await field.on_input?.(
			'SELECT id, name, note FROM users ORDER BY id',
		);
		await field.on_submit?.(
			'SELECT id, name, note FROM users ORDER BY id',
			[],
		);
		tree = view.render(view_context);
		expect(
			walk(tree).some(
				(node) =>
					node.type === 'text' && node.content.includes('2 rows'),
			),
		).toBe(true);
		expect(
			walk(tree).some(
				(node) =>
					node.type === 'button' && node.label.includes('Ada'),
			),
		).toBe(true);

		const row = walk(tree).find(
			(node) => node.type === 'button' && node.label.includes('Ada'),
		);

		if (row?.type !== 'button') throw new Error('Result row missing');
		await row.on_press();
		view.on_key?.(
			{
				name: 'c',
				ctrl: true,
				meta: false,
				shift: false,
				kind: 'press',
			},
			view_context,
		);
		expect(copied).toEqual(['id\tname\tnote\n1\tAda\tNULL']);
		view.on_key?.(
			{
				name: 'escape',
				ctrl: false,
				meta: false,
				shift: false,
				kind: 'press',
			},
			view_context,
		);
		expect(
			editor()?.type === 'composer' && editor()?.value,
		).toContain('SELECT id');
		cleanup?.();
	} finally {
		cwd.remove();
		outside.remove();
	}
});

test('empty results and invalid SQL keep the editable draft and report the error', async () => {
	const temp = temp_folder();

	try {
		const path = database(temp.folder, 'empty.db');
		const copied: string[] = [];
		const { ctx, view_context } = harness(copied);
		const view = create_sqlite_view(temp.folder, path, ctx);
		const cleanup = view.mount!(view_context);

		const db_button = walk(view.render(view_context)).find(
			(node) => node.type === 'button' && node.label === 'empty.db',
		);

		if (db_button?.type !== 'button')
			throw new Error('Database button missing');
		await db_button.on_press();

		const editor = () =>
			walk(view.render(view_context)).find(
				(node) => node.type === 'composer',
			);

		let field = editor();

		if (field?.type !== 'composer')
			throw new Error('SQL editor missing');
		await field.on_submit?.('SELECT * FROM empty', []);
		let tree = view.render(view_context);
		expect(
			walk(tree).some(
				(node) => node.type === 'text' && node.content === 'No rows.',
			),
		).toBe(true);
		field = walk(tree).find((node) => node.type === 'composer');

		if (field?.type !== 'composer')
			throw new Error('SQL editor missing');
		await field.on_submit?.('SELECT FROM', []);
		tree = view.render(view_context);
		expect(
			walk(tree).some(
				(node) =>
					node.type === 'text' && node.content.includes('SQL error'),
			),
		).toBe(true);
		field = walk(tree).find((node) => node.type === 'composer');
		expect(field?.type === 'composer' && field.value).toBe(
			'SELECT FROM',
		);
		cleanup?.();
	} finally {
		temp.remove();
	}
});

test('opening the view does not create or open a missing database', async () => {
	const temp = temp_folder();

	try {
		const path = join(temp.folder, 'missing.db');
		const { ctx, view_context } = harness([]);
		const view = create_sqlite_view(temp.folder, path, ctx);
		view.mount!(view_context);
		expect(existsSync(path)).toBe(false);

		const db_button = walk(view.render(view_context)).find(
			(node) => node.type === 'button' && node.label === 'missing.db',
		);

		if (db_button?.type !== 'button')
			throw new Error('Database button missing');
		await db_button.on_press();
		expect(existsSync(path)).toBe(false);
	} finally {
		temp.remove();
	}
});

test('view layout adapts to wide and narrow terminals and uses Ctrl+Enter submission', () => {
	const temp = temp_folder();

	try {
		const { ctx, view_context } = harness([]);
		const view = create_sqlite_view(temp.folder, undefined, ctx);
		const wide_context = { ...view_context, width: 160 };
		let tree = view.render(wide_context);
		expect(tree.type).toBe('row');
		let editor = walk(tree).find((node) => node.type === 'composer');
		expect(editor?.type === 'composer' && editor.submit_key).toBe(
			'ctrl+enter',
		);
		const narrow_context = { ...view_context, width: 80 };
		tree = view.render(narrow_context);
		expect(tree.type).toBe('column');
		const texts = walk(tree).filter((node) => node.type === 'text');
		const key = texts.findIndex((node) => node.content === 'Enter');
		expect(texts[key]).toMatchObject({ bold: true });
		expect(texts[key + 1]).toMatchObject({
			content: 'newline',
			tone: 'muted',
		});
	} finally {
		temp.remove();
	}
});

test('database discovery is local by default and explicit paths are preserved', () => {
	const temp = temp_folder();
	const outside = temp_folder();

	try {
		database(temp.folder, 'one.db');
		database(temp.folder, 'two.sqlite3');
		expect(database_candidates(temp.folder)).toHaveLength(2);
		expect(
			database_candidates(
				temp.folder,
				join(outside.folder, 'missing.db'),
			),
		).toEqual([join(outside.folder, 'missing.db')]);
	} finally {
		temp.remove();
		outside.remove();
	}
});
