import {
	closeSync,
	constants,
	fchmodSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
	DatabaseSync,
	type SQLInputValue,
	type StatementSync,
} from 'node:sqlite';
import { database_location } from './location.ts';

type Named = Record<string, SQLInputValue>;

type Bindings = SQLInputValue[] | Named;

type Args<Params> = Params extends SQLInputValue[]
	? Params
	: [Params];

export type Statement<
	Row = unknown,
	Params extends Bindings = SQLInputValue[],
> = {
	get(...params: Args<Params>): Row | undefined;
	all(...params: Args<Params>): Row[];
	values(...params: Args<Params>): unknown[][];
	run(...params: Args<Params>): {
		changes: number;
		rowid: number;
	};
};

export type Database = {
	readonly filename: string;
	exec(sql: string): void;
	prepare<Row = unknown, Params extends Bindings = SQLInputValue[]>(
		sql: string,
	): Statement<Row, Params>;
	transaction<A extends unknown[], R>(
		fn: (...args: A) => R,
		mode?: 'deferred' | 'immediate',
	): (...args: A) => R;
	close(): void;
	[Symbol.dispose](): void;
};

type SqliteStatement = Pick<StatementSync, 'setReturnArrays'> & {
	get(...params: Args<Bindings>): ReturnType<StatementSync['get']>;
	all(...params: Args<Bindings>): ReturnType<StatementSync['all']>;
	run(...params: Args<Bindings>): ReturnType<StatementSync['run']>;
};

function wrap_statement<Row>(
	statement: SqliteStatement,
): Statement<Row, Bindings> {
	return {
		get(...params) {
			return statement.get(...params) as Row | undefined;
		},
		all(...params) {
			return statement.all(...params) as Row[];
		},
		values(...params) {
			statement.setReturnArrays(true);

			try {
				const rows = statement.all(...params);

				if (!rows.every((row) => Array.isArray(row)))
					throw new Error('Expected SQLite array rows.');

				return rows;
			} finally {
				statement.setReturnArrays(false);
			}
		},
		run(...params) {
			const result = statement.run(...params);

			return {
				changes: Number(result.changes),
				rowid: Number(result.lastInsertRowid),
			};
		},
	};
}

const begin = {
	deferred: 'BEGIN',
	immediate: 'BEGIN IMMEDIATE',
};

function wrap_database(
	raw: DatabaseSync,
	filename: string,
): Database {
	let depth = 0;

	return {
		filename,
		exec: (sql) => {
			raw.exec(sql);
		},
		prepare: (sql) => wrap_statement(raw.prepare(sql)),
		transaction:
			(fn, mode = 'deferred') =>
			(...args) => {
				const nested = depth > 0;
				const name = `svarness_${depth}`;
				raw.exec(nested ? `SAVEPOINT ${name}` : begin[mode]);
				depth++;

				try {
					const result = fn(...args);
					raw.exec(nested ? `RELEASE ${name}` : 'COMMIT');

					return result;
				} catch (error) {
					if (raw.isTransaction) {
						raw.exec(
							nested
								? `ROLLBACK TO ${name}; RELEASE ${name}`
								: 'ROLLBACK',
						);
					}

					throw error;
				} finally {
					depth--;
				}
			},
		close: () => {
			raw.close();
		},
		[Symbol.dispose]: () => {
			if (raw.isOpen) raw.close();
		},
	};
}

export {
	absolute_database_path,
	config_file,
	database_location,
	save_database_path,
	saved_database_path,
	state_dir,
	type DatabaseLocation,
	type DatabaseSource,
} from './location.ts';

function database_path(path: string | undefined) {
	if (path === ':memory:') return path;
	const file = resolve(path ?? database_location().path);
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });

	const fd = openSync(
		file,
		constants.O_CREAT |
			constants.O_RDWR |
			constants.O_NOFOLLOW |
			constants.O_NONBLOCK,
		0o600,
	);

	try {
		if (!fstatSync(fd).isFile())
			throw new Error('Database must be a regular file');
		fchmodSync(fd, 0o600);
	} finally {
		closeSync(fd);
	}

	return file;
}

export function open_database(
	path = database_location().path,
): Database {
	const file = database_path(path);
	const db = wrap_database(new DatabaseSync(file), file);

	try {
		db.exec('PRAGMA foreign_keys = ON');

		if (file !== ':memory:') {
			db.exec('PRAGMA journal_mode = WAL');
			db.exec('PRAGMA busy_timeout = 5000');
			db.exec('PRAGMA synchronous = NORMAL');
		}

		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

export type Migration = { version: number; sql: string };

export function apply_schema(
	db: Database,
	module: string,
	version: number,
	sql: string,
	migrations: readonly Migration[] = [],
): void {
	db.exec(
		'CREATE TABLE IF NOT EXISTS schema_versions (module TEXT PRIMARY KEY, version INTEGER NOT NULL)',
	);

	const read = db.prepare<{ version: number }, [string]>(
		'SELECT version FROM schema_versions WHERE module = ?',
	);

	const apply = db.transaction(() => {
		const found = read.get(module)?.version;

		if (found === undefined) {
			db.exec(sql);
			db.prepare(
				'INSERT INTO schema_versions (module, version) VALUES (?, ?)',
			).run(module, version);
		} else if (found > version) {
			throw new Error(
				`${module} schema is version ${found}, this build needs ${version}. This database was written by a newer svarness; upgrade svarness.`,
			);
		} else if (found < version) {
			const steps = migrations
				.filter((m) => m.version > found && m.version <= version)
				.sort((a, b) => a.version - b.version);

			for (let v = found + 1; v <= version; v++) {
				if (steps[v - found - 1]?.version !== v)
					throw new Error(
						`${module} schema is version ${found}, this build needs ${version}, and there is no migration to version ${v}. Delete ${db.filename} to start fresh.`,
					);
			}

			for (const step of steps) db.exec(step.sql);
			db.prepare(
				'UPDATE schema_versions SET version = ? WHERE module = ?',
			).run(version, module);
		}
	}, 'immediate');

	apply();
}

export const read_sql = (url: URL): string =>
	readFileSync(url, 'utf8');

export function count_rows(db: Database, table: string) {
	const name = table.replaceAll('"', '""');

	return db
		.prepare<{ n: number }, []>(`SELECT count(*) AS n FROM "${name}"`)
		.get()!.n;
}

export function revision_reader(db: Database) {
	const read = db.prepare<{ revision: number }>(
		'SELECT data_version + total_changes() AS revision FROM pragma_data_version',
	);

	return () => read.get()!.revision;
}

export function database_bytes(db: Database): number {
	if (db.filename === ':memory:' || db.filename === '') return 0;

	return [db.filename, `${db.filename}-wal`].reduce((sum, file) => {
		try {
			return sum + statSync(file).size;
		} catch {
			return sum;
		}
	}, 0);
}

export function compact_database(db: Database) {
	const before = database_bytes(db);
	db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
	db.exec('VACUUM');
	db.exec('PRAGMA wal_checkpoint(TRUNCATE)');

	return { before, after: database_bytes(db) };
}
