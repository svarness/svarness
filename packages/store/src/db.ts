import {
	closeSync,
	constants,
	existsSync,
	fchmodSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
	DatabaseSync,
	type SQLInputValue,
	type StatementSync,
} from 'node:sqlite';

export const SCHEMA_VERSION = 1;

export const read_sql = (url: URL): string =>
	readFileSync(url, 'utf8');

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

function database_path(path: string) {
	if (path === ':memory:') return path;
	const file = resolve(path);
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

function read_user_version(db: Database): number {
	return db
		.prepare<{ user_version: number }, []>('PRAGMA user_version')
		.get()!.user_version;
}

function has_tables(db: Database): boolean {
	return (
		db
			.prepare<{ n: number }, []>(
				"SELECT 1 AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' LIMIT 1",
			)
			.get() !== undefined
	);
}

function rotate_old_database(file: string) {
	let target = `${file}.old`;

	if (existsSync(target)) target = `${file}.old.${Date.now()}`;
	renameSync(file, target);

	for (const suffix of ['-wal', '-shm']) {
		const sidecar = `${file}${suffix}`;

		if (existsSync(sidecar)) {
			try {
				renameSync(sidecar, `${target}${suffix}`);
			} catch {}
		}
	}
}

function configure_pragmas(db: Database, file: string) {
	db.exec('PRAGMA foreign_keys = ON');

	if (file !== ':memory:') {
		db.exec('PRAGMA journal_mode = WAL');
		db.exec('PRAGMA busy_timeout = 5000');
		db.exec('PRAGMA synchronous = NORMAL');
	}
}

function ensure_schema(db: Database, schema: string) {
	const version = read_user_version(db);

	if (version === SCHEMA_VERSION) return;

	if (version > SCHEMA_VERSION)
		throw new Error(
			`Database schema is version ${version}, this build needs ${SCHEMA_VERSION}. This database was written by a newer svarness; upgrade svarness.`,
		);

	db.transaction(() => {
		const current = read_user_version(db);

		if (current === SCHEMA_VERSION) return;

		if (current > SCHEMA_VERSION)
			throw new Error(
				`Database schema is version ${current}, this build needs ${SCHEMA_VERSION}. This database was written by a newer svarness; upgrade svarness.`,
			);

		db.exec(schema);
		db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
	}, 'immediate')();
}

function maybe_rotate_file(db: Database, file: string): Database {
	const version = read_user_version(db);

	if (version === SCHEMA_VERSION || !has_tables(db)) return db;

	if (version > SCHEMA_VERSION)
		throw new Error(
			`Database schema is version ${version}, this build needs ${SCHEMA_VERSION}. This database was written by a newer svarness; upgrade svarness.`,
		);

	db.close();
	rotate_old_database(file);
	database_path(file);

	return wrap_database(new DatabaseSync(file), file);
}

export function open_database(
	path: string,
	schema?: string,
): Database {
	const file = database_path(path);
	let db = wrap_database(new DatabaseSync(file), file);

	try {
		if (file !== ':memory:') {
			db.exec('PRAGMA busy_timeout = 5000');

			if (schema !== undefined) db = maybe_rotate_file(db, file);
		}

		configure_pragmas(db, file);

		if (schema !== undefined) ensure_schema(db, schema);

		return db;
	} catch (error) {
		db.close();
		throw error;
	}
}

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
