---
'svarness': minor
---

Store settings in `settings.json`, durable chat history in
`history.db`, and high-churn observability, usage and context data in
`observability.db` instead of a single `state.db`. Existing pre-v1
databases rotate safely to `.old`, and the legacy `session.legacy()`
extension API has been removed.

To migrate existing data from `state.db` (or `state.db.old`) after
launching the updated CLI once to initialise the new files, save and
run this one-off script with Node 26 (`node migrate-state-db.mjs`):

```js
import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const stateDir = join(
	process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
	'svarness',
);
const configDir = join(
	process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
	'svarness',
);
const oldPath =
	process.argv[2] ||
	(existsSync(join(stateDir, 'state.db'))
		? join(stateDir, 'state.db')
		: join(stateDir, 'state.db.old'));

const hasTable = (db, schema, name) =>
	Boolean(
		db
			.prepare(
				`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`,
			)
			.get(name),
	);

const copyTable = (db, table) => {
	if (!hasTable(db, 'old', table)) return 0;
	const cols = db
		.prepare(`PRAGMA main.table_info(${table})`)
		.all()
		.map((c) => c.name);
	const oldCols = new Set(
		db
			.prepare(`PRAGMA old.table_info(${table})`)
			.all()
			.map((c) => c.name),
	);
	const shared = cols.filter((c) => oldCols.has(c)).join(', ');
	return db
		.prepare(
			`INSERT OR IGNORE INTO main.${table} (${shared}) SELECT ${shared} FROM old.${table}`,
		)
		.run().changes;
};

const oldDb = new DatabaseSync(oldPath, { readOnly: true });
if (hasTable(oldDb, 'main', 'settings')) {
	const file = join(configDir, 'settings.json');
	const current = existsSync(file)
		? JSON.parse(readFileSync(file, 'utf8'))
		: {};
	for (const { key, value } of oldDb
		.prepare('SELECT key, value FROM settings')
		.all())
		current[key] ??= value;
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	writeFileSync(file, `${JSON.stringify(current, null, '\t')}\n`, {
		mode: 0o600,
	});
}
oldDb.close();

const hist = new DatabaseSync(join(stateDir, 'history.db'));
hist.exec(
	`ATTACH DATABASE '${oldPath.replaceAll("'", "''")}' AS old`,
);
hist.exec('BEGIN IMMEDIATE');
for (const t of [
	'sessions',
	'turns',
	'messages',
	'team_mail',
	'composer_library',
])
	console.log('history', t, copyTable(hist, t));
hist.exec('COMMIT');
hist.close();

const obs = new DatabaseSync(join(stateDir, 'observability.db'));
obs.exec(`ATTACH DATABASE '${oldPath.replaceAll("'", "''")}' AS old`);
obs.exec('BEGIN IMMEDIATE');
for (const t of [
	'context_sources',
	'context_chunks',
	'events',
	'eval_runs',
	'message_deliveries',
])
	console.log('observability', t, copyTable(obs, t));
if (hasTable(obs, 'old', 'side_requests')) {
	const n = obs
		.prepare(
			`INSERT OR IGNORE INTO main.events
				(workspace, session_id, turn_id, turn_ordinal, sequence, ts, type, provider, model,
				 payload_json, tool_name, is_error, error_text, duration_ms,
				 input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
			SELECT workspace, session_id, 'side:legacy:' || id, 0, 0, ended_at, 'side_request', provider, model,
				 json_object('kind', kind, 'stop_reason', stop_reason), kind,
				 CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END, error, max(0, ended_at - started_at),
				 input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd
			FROM old.side_requests`,
		)
		.run().changes;
	console.log('observability side_requests -> events', n);
}
obs.exec('COMMIT');
obs.close();
```
