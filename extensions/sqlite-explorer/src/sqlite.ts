import { readdirSync, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type SqliteDatabase = DatabaseSync;

export type QueryResult = {
	columns: string[];
	rows: unknown[][];
};

const database_extensions = new Set(['.db', '.sqlite', '.sqlite3']);

export function database_label(path: string): string {
	return basename(path) || path;
}

export function database_paths(folder: string): string[] {
	try {
		return readdirSync(folder, { withFileTypes: true })
			.filter(
				(entry) =>
					entry.isFile() &&
					database_extensions.has(extname(entry.name).toLowerCase()),
			)
			.map((entry) => resolve(folder, entry.name))
			.sort((a, b) => a.localeCompare(b));
	} catch {
		return [];
	}
}

export function database_candidates(
	cwd: string,
	explicit_path?: string,
): string[] {
	if (!explicit_path) return database_paths(cwd);

	const path = resolve(cwd, explicit_path);

	try {
		if (statSync(path).isDirectory()) return database_paths(path);
	} catch {
		// Keep an explicit missing path visible so its open error is actionable.
	}

	return [path];
}

export function open_sqlite(path: string): SqliteDatabase {
	if (!statSync(path).isFile())
		throw new Error(`Not a database file: ${path}`);

	return new DatabaseSync(path, { timeout: 5000 });
}

export function table_names(db: SqliteDatabase): string[] {
	const rows = db
		.prepare(
			"SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT GLOB 'sqlite_*' ORDER BY name",
		)
		.all() as { name?: unknown }[];

	return rows
		.map((row) => row.name)
		.filter((name): name is string => typeof name === 'string');
}

export function table_fields(db: SqliteDatabase, table: string) {
	return db
		.prepare(
			'SELECT name, type, pk, "notnull" AS required, dflt_value, hidden FROM pragma_table_xinfo(?) ORDER BY cid',
		)
		.all(table)
		.map((field) => ({
			name: String(field.name),
			type: String(field.type || 'No declared type'),
			constraints: [
				field.pk && 'PRIMARY KEY',
				field.required && 'NOT NULL',
				field.hidden === 1 && 'HIDDEN',
				Number(field.hidden) > 1 && 'GENERATED',
				field.dflt_value !== null && 'DEFAULT ' + field.dflt_value,
			]
				.filter(Boolean)
				.join(' • '),
		}));
}

function quote_identifier(value: string): string {
	return '"' + value.replaceAll('"', '""') + '"';
}

export function table_query(name: string): string {
	return `SELECT * FROM ${quote_identifier(name)} LIMIT 100`;
}

export function query_database(
	db: SqliteDatabase,
	sql: string,
): QueryResult {
	const statement = db.prepare(sql);
	const columns = statement.columns().map((column) => column.name);
	statement.setReturnArrays(true);
	statement.setReadBigInts(true);

	return { columns, rows: statement.all() as unknown as unknown[][] };
}

export function display_value(value: unknown): string {
	if (value === null) return 'NULL';

	if (value === undefined) return '';

	if (typeof value === 'bigint') return value.toString();

	if (value instanceof Uint8Array)
		return `<${value.byteLength} bytes>`;

	if (typeof value === 'object') {
		try {
			return JSON.stringify(value);
		} catch {
			return String(value);
		}
	}

	return String(value);
}
