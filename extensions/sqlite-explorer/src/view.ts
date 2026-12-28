import type {
	ExtensionContext,
	ExtensionView,
	ViewContext,
	ViewNode,
} from 'svarness';
import {
	database_candidates,
	database_label,
	display_value,
	open_sqlite,
	query_database,
	table_fields,
	table_names,
	table_query,
	type QueryResult,
	type SqliteDatabase,
} from './sqlite.ts';

function shortcuts(width: number): ViewNode {
	const pairs = [
		['Tab', 'focus'],
		['Enter', 'newline'],
		['Ctrl+Enter', 'run'],
		['^C', 'copy row'],
	];

	const line = pairs.map((pair) => pair.join(' ')).join('   ');

	if (line.length > width)
		return { type: 'text', tone: 'muted', content: line };

	return {
		type: 'row',
		gap: 3,
		children: pairs.map(([key, action]) => ({
			type: 'row',
			gap: 1,
			children: [
				{ type: 'text', content: key, bold: true },
				{ type: 'text', content: action, tone: 'muted' },
			],
		})),
	};
}

function button(
	label: string,
	id: string,
	on_press: () => void,
	selected = false,
): ViewNode {
	return { type: 'button', id, label, selected, on_press };
}

function heading(content: string): ViewNode {
	return { type: 'text', content, tone: 'accent', bold: true };
}

function message(cause: unknown) {
	return cause instanceof Error ? cause.message : String(cause);
}

export function create_sqlite_view(
	cwd: string,
	explicit_path: string | undefined,
	ctx: { ui: Pick<ExtensionContext['ui'], 'copy_text'> },
): ExtensionView {
	const paths = database_candidates(cwd, explicit_path);
	let db: SqliteDatabase | undefined;
	let current: string | undefined;
	let tables: string[] = [];
	let table: string | undefined;
	let fields: ReturnType<typeof table_fields> = [];
	let draft = '';
	let result: QueryResult | undefined;
	let selected: number | undefined;
	let error: string | undefined;
	let show_fields = false;

	function clear_results() {
		result = undefined;
		selected = undefined;
		error = undefined;
		show_fields = false;
	}

	function select_database(path: string, view: ViewContext) {
		db?.close();
		db = undefined;

		if (table && draft === table_query(table)) draft = '';
		current = path;
		table = undefined;
		tables = [];
		clear_results();

		try {
			db = open_sqlite(path);
			tables = table_names(db);
			view.focus('sql-editor');
		} catch (cause) {
			db?.close();
			db = undefined;
			error = `Could not open ${path}: ${message(cause)}`;
		}
	}

	function inspect(name: string, view: ViewContext) {
		if (!db) return;

		try {
			fields = table_fields(db, name);

			if (!draft.trim() || (table && draft === table_query(table)))
				draft = table_query(name);
			table = name;
			show_fields = true;
			view.focus('sql-editor');
		} catch (cause) {
			error = message(cause);
			show_fields = false;
		}
	}

	function submit(sql: string) {
		draft = sql;
		clear_results();

		if (!db) error = 'Select a database first.';
		else if (!sql.trim()) error = 'Enter SQL before running it.';
		else {
			try {
				result = query_database(db, sql);
				tables = table_names(db);

				if (table && tables.includes(table))
					fields = table_fields(db, table);
				else table = undefined;
			} catch (cause) {
				error = `SQL error: ${message(cause)}`;
			}
		}
	}

	function browser(view: ViewContext): ViewNode {
		const children = [heading('Databases')];

		if (!paths.length)
			children.push({
				type: 'text',
				content:
					'No databases found. Use /sqlite with a file or directory.',
			});

		for (const path of paths) {
			children.push(
				button(
					database_label(path),
					'db:' + path,
					() => select_database(path, view),
					path === current,
				),
			);

			if (path !== current || !db) continue;
			children.push(heading(`Tables • ${tables.length}`));

			for (const name of tables)
				children.push(
					button(
						name,
						'table:' + name,
						() => inspect(name, view),
						name === table,
					),
				);
		}

		return { type: 'scroll', id: 'databases', children };
	}

	function schema(): ViewNode[] {
		return [
			heading(`${table} • ${fields.length} fields`),
			...fields.map(({ name, type, constraints }): ViewNode => ({
				type: 'text',
				content: [name, type, constraints]
					.filter(Boolean)
					.join(' • '),
			})),
		];
	}

	function results(): ViewNode[] {
		if (error)
			return [{ type: 'text', tone: 'danger', content: error }];

		if (!result)
			return [
				{
					type: 'text',
					tone: 'muted',
					content: db
						? 'Select a table to inspect its fields, or write a query.'
						: 'Select a database to browse its tables.',
				},
			];
		const { columns, rows } = result;

		const children = [
			heading(
				`${rows.length} row${rows.length === 1 ? '' : 's'} • ${columns.length} column${columns.length === 1 ? '' : 's'}`,
			),
		];

		if (columns.length)
			children.push({
				type: 'text',
				content: '  ' + columns.join(' | '),
				bold: true,
			});

		if (!rows.length)
			children.push({ type: 'text', content: 'No rows.' });
		rows.forEach((row, i) =>
			children.push(
				button(
					row.map(display_value).join(' | '),
					'row:' + i,
					() => {
						selected = i;
					},
					selected === i,
				),
			),
		);

		return children;
	}

	return {
		title: 'SQLite Explorer',
		get tab_title() {
			return current
				? 'SQLite: ' + database_label(current)
				: 'SQLite Explorer';
		},
		mount(view) {
			if (paths.length) view.focus('db:' + paths[0]);

			return () => db?.close();
		},
		on_key(key) {
			if (key.kind !== 'press' || !key.ctrl || key.name !== 'c')
				return;

			if (show_fields || !result || selected === undefined) return;

			const tsv = [result.columns, result.rows[selected]]
				.map((row) => row.map(display_value).join('\t'))
				.join('\n');

			void ctx.ui.copy_text?.(tsv);

			return true;
		},
		render(view) {
			const narrow = view.width < 90;

			const editor: ViewNode = {
				type: 'composer',
				id: 'sql-editor',
				title: 'SQL',
				language: 'sql',
				submit_key: 'ctrl+enter',
				value: draft,
				placeholder: 'Write SQL; Ctrl+Enter runs it',
				on_input(value) {
					draft = value;
				},
				on_submit: submit,
			};

			const children: ViewNode[] = [editor];

			if (table && (result || error))
				children.push({
					type: 'row',
					gap: 2,
					children: [
						button(
							'Fields',
							'fields-tab',
							() => {
								show_fields = true;
							},
							show_fields,
						),
						button(
							'Results',
							'results-tab',
							() => {
								show_fields = false;
							},
							!show_fields,
						),
					],
				});
			children.push(
				{
					type: 'scroll',
					id: show_fields ? 'fields' : 'results',
					grow: 1,
					children: show_fields ? schema() : results(),
				},
				shortcuts(view.width),
			);

			return {
				type: narrow ? 'column' : 'row',
				height: '100%',
				gap: 1,
				children: [
					{
						...browser(view),
						...(narrow
							? { height: '28%' as const }
							: { width: '24%' as const }),
					},
					{ type: 'column', grow: 1, children },
				],
			};
		},
	};
}
