import type { ChatMessage } from '@svarness/domain';
import { request_record } from '@svarness/domain/testing';
import { open_databases, type Database } from '@svarness/store';
import { temp_folder } from '@svarness/test-support';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import {
	open_session_stores,
	type StoreDatabases,
} from './open-stores.ts';
import {
	prune_at_startup,
	prune_sessions,
	storage_services,
	type SessionRetention,
} from './storage.ts';

const day = 24 * 60 * 60 * 1000;
const w = 'work';
const month = { session_days: 30, undo_days: 30 };

const req = request_record({
	provider: 'p',
	model: 'm',
	started_at: 1,
	ended_at: 2,
	input_tokens: 1,
	output_tokens: 1,
	cost_usd: 0.1,
});

const tool = {
	type: 'tool_end' as const,
	call_id: 'c',
	name: 'read',
	started_at: 1,
	ended_at: 2,
	is_error: false,
	result_bytes: 3,
};

const diff: ChatMessage = {
	role: 'assistant',
	text: 'done',
	changes: [
		{
			path: 'a.ts',
			status: 'applied',
			before: 'old',
			after: 'new',
		},
	],
};

const stores_for = (dbs: StoreDatabases) =>
	open_session_stores(
		dbs,
		() => false,
		(t) => t,
	);

function record_turn(
	stores: ReturnType<typeof stores_for>,
	id: string,
	at = Date.now(),
) {
	const where = { workspace: w, session_id: id };
	stores.observability.record(where, 0, {
		type: 'request',
		...req,
		started_at: at - 1,
		ended_at: at,
	});
	stores.observability.record(where, 0, {
		...tool,
		started_at: at - 1,
		ended_at: at,
	});
	stores.observability.end_turn(where);
}

function setup(ages: Record<string, number>) {
	const dbs = open_databases(':memory:');
	onTestFinished(() => dbs.close());
	const stores = stores_for(dbs);
	const { history } = stores;
	const now = Date.now();

	const updated = dbs.history.prepare(
		'UPDATE sessions SET updated = ? WHERE workspace = ? AND id = ?',
	);

	for (const [id, age] of Object.entries(ages)) {
		history.save(w, id, [
			{ role: 'user', text: `question ${id}` },
			diff,
		]);
		record_turn(stores, id, now);
		stores.observability.record_side(w, id, 'naming', {
			...req,
			started_at: now - 1,
			ended_at: now,
			cost_usd: 0.01,
		});
		updated.run(now - age * day, w, id);
	}

	function agent(parent: string, id: string, age: number) {
		history.save_agent(w, parent, id, id, [
			{ role: 'user', text: 'task' },
		]);
		updated.run(now - age * day, w, id);
	}

	function prune(retention: SessionRetention, ...open: string[]) {
		const keep = open.map((id) => ({ workspace: w, id }));

		return prune_sessions(dbs, stores, retention, keep, now);
	}

	return { dbs, stores, history, agent, prune };
}

const ids = (db: Database) =>
	db
		.prepare<{ id: string }, []>(
			'SELECT id FROM sessions ORDER BY id',
		)
		.all()
		.map((r) => r.id);

const rows = (db: Database, table: string) =>
	db
		.prepare<{ n: number }, []>(`SELECT count(*) AS n FROM ${table}`)
		.get()!.n;

const event_rows = (db: Database, type: string) =>
	db
		.prepare<{ n: number }, [string]>(
			'SELECT count(*) AS n FROM events WHERE type = ?',
		)
		.get(type)!.n;

test.each([0, -1, Number.NaN])(
	'a retention of %s days keeps sessions and their undo data',
	(days) => {
		const { dbs, history, prune } = setup({
			ancient: 5000,
			recent: 0,
		});

		const before = history.load(w, 'ancient');
		expect(prune({ session_days: days, undo_days: days })).toEqual({
			sessions: 0,
			undo: 0,
		});
		expect(ids(dbs.history)).toEqual(['ancient', 'recent']);
		expect(history.load(w, 'ancient')).toEqual(before);
		expect(rows(dbs.history, 'turns')).toBe(2);
		expect(rows(dbs.history, 'messages')).toBe(4);
		expect(event_rows(dbs.observability, 'request')).toBe(2);
	},
);

test('only sessions past the limit go with their turns, messages and events', () => {
	const { dbs, stores, prune } = setup({ old: 91, fresh: 90 });
	const old = stores.context.store(w, 'old');
	const fresh = stores.context.store(w, 'fresh');

	for (const store of [old, fresh])
		store.capture({
			tool: 'read',
			summary: 'notes',
			text: 'example',
		});

	const indexed = dbs.history.prepare<{ n: number }, [string]>(
		'SELECT count(*) AS n FROM message_fts WHERE message_fts MATCH ?',
	);

	expect(indexed.get('old')!.n).toBe(1);
	expect(prune({ session_days: 90, undo_days: 0 })).toEqual({
		sessions: 1,
		undo: 0,
	});
	expect(ids(dbs.history)).toEqual(['fresh']);
	expect(old.search('example')).toHaveLength(0);
	expect(fresh.search('example')).toHaveLength(1);
	expect(rows(dbs.history, 'turns')).toBe(1);
	expect(rows(dbs.history, 'messages')).toBe(2);
	expect(event_rows(dbs.observability, 'request')).toBe(1);
	expect(event_rows(dbs.observability, 'tool_end')).toBe(1);
	expect(event_rows(dbs.observability, 'side_request')).toBe(1);
	expect(indexed.get('old')!.n).toBe(0);
	expect(indexed.get('fresh')!.n).toBe(1);
});

test('an open session keeps its events and undo data however old it is', () => {
	const { dbs, history, prune } = setup({ open: 400, old: 400 });
	prune(month, 'open');
	expect(ids(dbs.history)).toEqual(['open']);
	expect(event_rows(dbs.observability, 'request')).toBe(1);
	expect(history.load(w, 'open')?.[1]).toMatchObject(diff);
});

test('a pinned widget protects its session and undo data', () => {
	const { dbs, history, prune } = setup({ pinned: 400, plain: 400 });
	history.save_pins(w, 'pinned', [
		{ source: 'git_status', args: {} },
	]);
	prune(month);
	expect(ids(dbs.history)).toEqual(['pinned']);
	expect(history.load(w, 'pinned')?.[1]).toMatchObject(diff);
});

test('a recent agent keeps its coordinator, and expired agents go with theirs', () => {
	const { dbs, stores, agent, prune } = setup({
		running: 400,
		gone: 400,
	});

	agent('running', 'agent-a', 30);
	agent('gone', 'agent-b', 31);
	record_turn(stores, 'agent-b');
	prune({ session_days: 30, undo_days: 0 });
	expect(ids(dbs.history)).toEqual(['agent-a', 'running']);
	expect(event_rows(dbs.observability, 'request')).toBe(1);
});

test('an open agent protects its coordinator and undo data', () => {
	const { dbs, history, agent, prune } = setup({ boss: 400 });
	agent('boss', 'agent-a', 400);
	prune(month, 'agent-a');
	expect(ids(dbs.history)).toEqual(['agent-a', 'boss']);
	expect(history.load(w, 'boss')?.[1]).toMatchObject(diff);
});

test('undo data goes before the session, which stays and still reads', () => {
	const { dbs, history, prune } = setup({ middle: 31, fresh: 30 });
	expect(prune({ session_days: 0, undo_days: 30 })).toEqual({
		sessions: 0,
		undo: 1,
	});
	expect(ids(dbs.history)).toEqual(['fresh', 'middle']);
	expect(history.load(w, 'middle')?.[1]).toMatchObject({
		text: 'done',
		changes: [{ path: 'a.ts', status: 'applied', omitted: true }],
	});
	expect(history.load(w, 'fresh')?.[1]).toMatchObject(diff);
});

test('failed deletion rolls back events too, and only startup swallows the error', () => {
	const { dbs, stores, prune } = setup({ old: 100 });
	dbs.history
		.exec(`CREATE TEMP TRIGGER fail_delete BEFORE DELETE ON sessions
		BEGIN SELECT RAISE(ABORT, 'delete failed'); END`);
	expect(() => prune(month)).toThrow('delete failed');
	expect(ids(dbs.history)).toEqual(['old']);
	expect(event_rows(dbs.observability, 'request')).toBe(1);

	const startup = () => prune_at_startup(dbs, w, stores, month, []);
	expect(startup).not.toThrow();
	expect(ids(dbs.history)).toEqual(['old']);
	expect(event_rows(dbs.observability, 'request')).toBe(1);
	dbs.history.exec('DROP TRIGGER fail_delete');
	startup();
	expect(ids(dbs.history)).toEqual([]);
	expect(event_rows(dbs.observability, 'request')).toBe(0);
});

test('the report counts each kind and compacting makes the files smaller', () => {
	const dir = temp_folder('svarness-storage-');
	using dbs = open_databases(dir);
	const stores = stores_for(dbs);

	for (let i = 0; i < 40; i++) {
		stores.history.save(w, `s${i}`, [
			{ role: 'user', text: 'x'.repeat(20_000) },
			{ role: 'assistant', text: 'y'.repeat(20_000) },
		]);
		record_turn(stores, `s${i}`);
	}

	const location = { path: dir, source: 'default' } as const;
	const storage = storage_services(dbs, location, stores);
	const report = storage.report();
	expect(report.location).toEqual(location);
	expect(report.history).toContainEqual({
		label: 'Sessions',
		value: 40,
	});
	expect(report.history).toContainEqual({
		label: 'Messages',
		value: 80,
	});
	expect(report.activity).toContainEqual({
		label: 'Model requests',
		value: 40,
	});
	expect(report.bytes).toBeGreaterThan(1_000_000);

	dbs.history.exec('DELETE FROM sessions');
	const { before, after } = storage.compact();
	expect(after).toBeLessThan(before / 10);
	expect(
		statSync(join(dir, 'history.db')).size +
			statSync(join(dir, 'observability.db')).size,
	).toBe(after);
});
