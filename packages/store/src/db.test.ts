import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vite-plus/test';
import { open_database, SCHEMA_VERSION } from './db.ts';
import { open_history_database } from './history/index.ts';
import { open_databases } from './index.ts';
import { open_observability_database } from './observability/index.ts';

test('open_databases creates private history.db and observability.db under XDG_STATE_HOME with foreign keys, WAL and v1 schema', () => {
	const state = mkdtempSync(join(tmpdir(), 'svarness-sqlite-'));

	const previous = [
		process.env.XDG_STATE_HOME,
		process.env.SVARNESS_DB_PATH,
		process.env.XDG_CONFIG_HOME,
	];

	process.env.XDG_STATE_HOME = state;
	process.env.XDG_CONFIG_HOME = state;
	delete process.env.SVARNESS_DB_PATH;

	try {
		using dbs = open_databases();
		const dir = join(state, 'svarness');
		expect(statSync(dir).mode & 0o777).toBe(0o700);
		expect(statSync(join(dir, 'history.db')).mode & 0o777).toBe(
			0o600,
		);
		expect(statSync(join(dir, 'observability.db')).mode & 0o777).toBe(
			0o600,
		);

		for (const db of [dbs.history, dbs.observability]) {
			expect(db.prepare('PRAGMA foreign_keys').values()).toEqual([
				[1],
			]);
			expect(db.prepare('PRAGMA journal_mode').values()).toEqual([
				['wal'],
			]);
			expect(db.prepare('PRAGMA user_version').values()).toEqual([
				[SCHEMA_VERSION],
			]);
		}

		expect(
			dbs.history
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sessions', 'events', 'settings')",
				)
				.values(),
		).toEqual([['sessions']]);
		expect(
			dbs.observability
				.prepare(
					"SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('events', 'context_sources', 'sessions', 'settings') ORDER BY name",
				)
				.values()
				.flat(),
		).toEqual(['context_sources', 'events']);
	} finally {
		if (previous[0] === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = previous[0];

		if (previous[1] === undefined)
			delete process.env.SVARNESS_DB_PATH;
		else process.env.SVARNESS_DB_PATH = previous[1];

		if (previous[2] === undefined) delete process.env.XDG_CONFIG_HOME;
		else process.env.XDG_CONFIG_HOME = previous[2];
		rmSync(state, { recursive: true, force: true });
	}
});

test('SVARNESS_DB_PATH=:memory: opens isolated in-memory databases', () => {
	const previous = process.env.SVARNESS_DB_PATH;
	process.env.SVARNESS_DB_PATH = ':memory:';

	try {
		using a = open_databases();
		using b = open_databases();
		a.history.exec('CREATE TABLE t (x)');
		expect(() =>
			b.history.prepare('SELECT * FROM t').all(),
		).toThrow();
		expect(() =>
			a.observability.prepare('SELECT * FROM t').all(),
		).toThrow();
	} finally {
		if (previous === undefined) delete process.env.SVARNESS_DB_PATH;
		else process.env.SVARNESS_DB_PATH = previous;
	}
});

test('open_history_database rotates a pre-v1 file database to .old and opens a fresh v1 database', () => {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-rotate-'));
	const path = join(dir, 'history.db');

	try {
		{
			const legacy = new DatabaseSync(path);
			legacy.exec(
				'CREATE TABLE schema_versions (module TEXT PRIMARY KEY, version INTEGER NOT NULL)',
			);
			legacy.exec(
				"INSERT INTO schema_versions VALUES ('history', 11)",
			);
			legacy.close();
		}

		{
			using db = open_history_database(path);
			expect(db.prepare('PRAGMA user_version').values()).toEqual([
				[SCHEMA_VERSION],
			]);
			expect(
				db
					.prepare(
						"SELECT name FROM sqlite_master WHERE name = 'schema_versions'",
					)
					.all(),
			).toEqual([]);
			expect(existsSync(`${path}.old`)).toBe(true);
		}

		// A second rotation when .old already exists appends a timestamp.
		{
			rmSync(path, { force: true });
			rmSync(`${path}-wal`, { force: true });
			rmSync(`${path}-shm`, { force: true });
			const legacy = new DatabaseSync(path);
			legacy.exec('CREATE TABLE old_table (x)');
			legacy.close();
		}

		{
			using db = open_history_database(path);
			expect(db.prepare('PRAGMA user_version').values()).toEqual([
				[SCHEMA_VERSION],
			]);
			const backups = readdirSync(dir).filter((name) =>
				name.startsWith('history.db.old'),
			);
			expect(backups.length).toBeGreaterThanOrEqual(2);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('open_observability_database refuses a database written by a newer schema version', () => {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-newer-'));
	const path = join(dir, 'observability.db');

	try {
		{
			const newer = new DatabaseSync(path);
			newer.exec('CREATE TABLE future (x)');
			newer.exec('PRAGMA user_version = 99');
			newer.close();
		}

		expect(() => open_observability_database(path)).toThrow(
			'Database schema is version 99, this build needs 1. This database was written by a newer svarness',
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('a failed commit rolls back and a retry can still nest writes', () => {
	using db = open_database(':memory:');
	db.exec(`
		CREATE TABLE parent (id INTEGER PRIMARY KEY);
		CREATE TABLE child (id INTEGER REFERENCES parent(id) DEFERRABLE INITIALLY DEFERRED);
	`);

	const insert = db.transaction(() =>
		db.exec('INSERT INTO child VALUES (1)'),
	);

	const save = db.transaction(insert);

	expect(save).toThrow('FOREIGN KEY constraint failed');
	expect(db.prepare('SELECT id FROM child').values()).toEqual([]);
	db.exec('INSERT INTO parent VALUES (1)');
	save();
	expect(db.prepare('SELECT id FROM child').values()).toEqual([[1]]);
});

test('a write waits for another process holding the write lock', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'svarness-sqlite-'));
	const path = join(dir, 'history.db');

	try {
		using db = open_history_database(path);
		expect(db.prepare('PRAGMA busy_timeout').values()).toEqual([
			[5000],
		]);
		expect(db.prepare('PRAGMA synchronous').values()).toEqual([[1]]);
		db.exec('CREATE TABLE t (x)');

		const holder = spawn(
			process.execPath,
			[
				'-e',
				`const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(process.argv[1]);
db.exec('BEGIN IMMEDIATE');
console.log('locked');
setTimeout(() => { db.exec('COMMIT'); }, 300);`,
				path,
			],
			{ stdio: ['ignore', 'pipe', 'inherit'] },
		);

		await once(holder.stdout, 'data');

		const started = performance.now();
		expect(() => db.exec('INSERT INTO t VALUES (1)')).not.toThrow();
		expect(performance.now() - started).toBeGreaterThan(100);
		expect(db.prepare('SELECT count(*) FROM t').values()).toEqual([
			[1],
		]);
		await once(holder, 'exit');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
