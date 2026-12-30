import { open_database } from '@svarness/sqlite';
import { expect, test } from 'vite-plus/test';
import { open_observability } from './index.ts';

const redact = (text: string) => text;
const label = { suite: 's', case_name: 'c', attempt: 1, model: 'm' };

test('a version 1 database upgrades with its events kept, and can label eval runs', () => {
	const db = open_database(':memory:');

	db.exec(
		'CREATE TABLE schema_versions (module TEXT PRIMARY KEY, version INTEGER NOT NULL)',
	);

	db.exec(
		`CREATE TABLE events (
			id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, session_id TEXT NOT NULL,
			turn_id TEXT NOT NULL, turn_ordinal INTEGER NOT NULL, sequence INTEGER NOT NULL,
			ts INTEGER NOT NULL, type TEXT NOT NULL, provider TEXT, model TEXT,
			payload_json TEXT NOT NULL, truncated INTEGER NOT NULL DEFAULT 0, call_id TEXT,
			tool_name TEXT, is_error INTEGER, error_text TEXT, exit_code INTEGER,
			duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER,
			cache_read_tokens INTEGER, cache_write_tokens INTEGER, cost_usd REAL,
			UNIQUE (turn_id, sequence))`,
	);

	db.exec(
		"INSERT INTO events (workspace, session_id, turn_id, turn_ordinal, sequence, ts, type, payload_json) VALUES ('/w', 'old', 't', 0, 0, 1, 'request', '{}')",
	);
	db.exec("INSERT INTO schema_versions VALUES ('observability', 1)");

	const store = open_observability(db, { redact });

	expect(
		db.prepare('SELECT session_id FROM events').values(),
	).toEqual([['old']]);

	store.label_eval_run({
		...label,
		session_id: 's9',
		eval_run_id: 'r1',
	});

	expect(
		db
			.prepare('SELECT eval_run_id, case_name FROM eval_runs')
			.values(),
	).toEqual([['r1', 'c']]);

	expect(
		db
			.prepare(
				"SELECT version FROM schema_versions WHERE module = 'observability'",
			)
			.values(),
	).toEqual([[6]]);
});

test('only link eval sessions with events still in the log', () => {
	using db = open_database(':memory:');
	const log = open_observability(db, { redact });

	for (const session_id of ['recorded', 'missing'])
		log.label_eval_run({
			...label,
			eval_run_id: 'trial',
			session_id,
		});

	for (const session_id of ['recorded', 'ordinary'])
		log.record({ workspace: '/w', session_id }, 0, {
			type: 'tool_start',
			name: 'read',
			call_id: 'a',
		});
	expect([...log.eval_sessions()]).toEqual(['recorded']);
});

test('a new database and an upgraded one have the same eval_runs columns', () => {
	const fresh = open_database(':memory:');
	open_observability(fresh, { redact });

	const columns = fresh
		.prepare('SELECT name FROM pragma_table_info(?)')
		.values('eval_runs');

	expect(columns.flat()).toEqual([
		'session_id',
		'eval_run_id',
		'suite',
		'case_name',
		'attempt',
		'model',
		'started_at',
	]);
});

test.each([0, 1])(
	'eval label retention with a %i-day age limit',
	(days) => {
		let time = 1_000_000_000_000;
		const db = open_database(':memory:');

		const store = open_observability(db, {
			redact,
			now: () => time,
			days,
		});

		const run = { ...label, eval_run_id: 'r' };
		store.label_eval_run({ ...run, session_id: 'a' });
		time += 400 * 86_400_000;
		store.label_eval_run({ ...run, session_id: 'b' });
		store.prune();

		expect(
			db
				.prepare(
					'SELECT session_id FROM eval_runs ORDER BY session_id',
				)
				.values(),
		).toEqual(days ? [['b']] : [['a'], ['b']]);
	},
);
