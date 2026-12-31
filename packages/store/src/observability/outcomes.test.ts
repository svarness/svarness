import { Conversation } from '@svarness/core';
import { memory_writer } from '@svarness/core/testing';
import type { ChatModel, TurnOutcome } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import type { Database } from '../db.ts';
import {
	max_payload_chars,
	open_observability,
	open_observability_database,
} from './index.ts';
import { observe_model } from './observe.ts';
import {
	request_event,
	rows,
	test_session as where,
} from './test/tool.ts';
import { session_trace, span_detail } from './trace.ts';

const redact = (text: string) => text.replaceAll('sk-live-1', '[x]');

const request = request_event(100, 200, {
	input_tokens: 1,
	output_tokens: 1,
	cost_usd: 0.1,
});

const check = (
	extra: Partial<Extract<TurnOutcome, { type: 'check' }>> = {},
): TurnOutcome => ({
	type: 'check',
	command: 'pnpm test',
	status: 'failed',
	exit_code: 1,
	started_at: 300,
	ended_at: 1300,
	output: 'boom',
	...extra,
});

const revert = (
	kind: 'undo' | 'rewind',
	files = true,
): TurnOutcome => ({
	type: 'revert',
	kind,
	files,
	reverted: 2,
	stale: 1,
	failed: 0,
});

function open(now = () => 5000) {
	const db = open_observability_database(':memory:');
	const store = open_observability(db, { redact, now });

	const run = (ordinal: number) => {
		store.record(where, ordinal, request);
		store.end_turn();
	};

	return { db, store, run };
}

const turns = (db: Database) =>
	rows(
		db,
		'SELECT turn_ordinal, check_outcome, reverted FROM turn_spans ORDER BY started_at, turn_ordinal',
	);

test('a check is written on the turn it ran after, redacted and capped', () => {
	const { db, store, run } = open();
	run(0);

	store.record_outcome(
		where,
		0,
		check({
			command: 'run --key sk-live-1',
			output: `sk-live-1 ${'x'.repeat(max_payload_chars)}`,
		}),
	);

	const [request_row, row] = rows(db);

	expect(row).toMatchObject({
		type: 'check',
		turn_id: request_row.turn_id,
		turn_ordinal: 0,
		sequence: 1,
		ts: 1300,
		duration_ms: 1000,
		exit_code: 1,
		is_error: 1,
		truncated: 1,
		tool_name: null,
		call_id: null,
	});

	const payload = JSON.parse(String(row.payload_json));
	expect(payload).toMatchObject({
		command: 'run --key [x]',
		status: 'failed',
		exit_code: 1,
	});
	expect(payload.output).toContain('[x] xxx');
	expect(String(row.payload_json).length).toBeLessThanOrEqual(
		max_payload_chars,
	);
	expect(String(row.error_text)).toContain('[x]');
	expect(String(row.error_text).length).toBeLessThan(2100);
});

test('turn_spans records passed, failed, aborted and unchecked outcomes', () => {
	const { db, store, run } = open();

	for (const ordinal of [0, 1, 2, 3, 4]) run(ordinal);
	store.record_outcome(
		where,
		0,
		check({ status: 'passed', exit_code: 0 }),
	);
	store.record_outcome(where, 1, check());
	store.record_outcome(where, 2, check({ exit_code: null }));
	store.record_outcome(
		where,
		3,
		check({ status: 'aborted', exit_code: null }),
	);

	expect(turns(db)).toEqual([
		{ turn_ordinal: 0, check_outcome: 'passed', reverted: 0 },
		{ turn_ordinal: 1, check_outcome: 'failed', reverted: 0 },
		{ turn_ordinal: 2, check_outcome: 'failed', reverted: 0 },
		{ turn_ordinal: 3, check_outcome: 'none', reverted: 0 },
		{ turn_ordinal: 4, check_outcome: 'none', reverted: 0 },
	]);

	expect(
		rows(
			db,
			"SELECT is_error, error_text FROM events WHERE type = 'check' AND turn_ordinal = 3",
		),
	).toEqual([{ is_error: null, error_text: null }]);
});

test('a revert marks the turn, undo and rewind alike, ignoring intervening side requests', () => {
	const { db, store, run } = open();
	run(0);
	store.record_side(where.workspace, where.session_id, 'naming', {
		started_at: 210,
		ended_at: 220,
		input_tokens: 5,
		output_tokens: 2,
		cache_read_tokens: 0,
		cache_write_tokens: 0,
		cost_usd: 0.01,
	});
	run(1);
	run(2);
	store.record_outcome(
		where,
		0,
		check({ status: 'passed', exit_code: 0 }),
	);
	store.record_outcome(where, 1, revert('undo'));
	store.record_outcome(where, 2, revert('rewind', false));

	expect(turns(db)).toEqual([
		{ turn_ordinal: 0, check_outcome: 'passed', reverted: 0 },
		{ turn_ordinal: 1, check_outcome: 'none', reverted: 1 },
		{ turn_ordinal: 2, check_outcome: 'none', reverted: 1 },
	]);

	const [row] = rows(
		db,
		"SELECT * FROM events WHERE type = 'revert'",
	);

	expect(JSON.parse(String(row.payload_json))).toEqual({
		kind: 'undo',
		files: true,
		reverted: 2,
		stale: 1,
		failed: 0,
	});

	expect(row).toMatchObject({ ts: 5000, turn_ordinal: 1 });
});

test('outcomes attach to the newest run, flush held runs, and skip unknown prompts', () => {
	const { db, store, run } = open();
	store.record_outcome(where, 0, revert('undo'));
	expect(rows(db, 'SELECT * FROM events')).toEqual([]);

	store.record(where, 0, request);
	store.record_outcome(where, 0, revert('rewind'));
	store.end_turn();
	run(0);
	store.record_outcome(
		where,
		0,
		check({ status: 'passed', exit_code: 0 }),
	);

	expect(
		rows(
			db,
			'SELECT check_outcome, reverted FROM turn_spans ORDER BY reverted DESC',
		),
	).toEqual([
		{ check_outcome: 'none', reverted: 1 },
		{ check_outcome: 'passed', reverted: 0 },
	]);
});

test('checks appear as spans in the trace and reverts mark their run', () => {
	const { db, store, run } = open();
	run(0);
	store.record_outcome(where, 0, check());
	store.record_outcome(where, 0, revert('undo'));
	run(1);
	store.record_outcome(
		where,
		1,
		check({ status: 'aborted', exit_code: null }),
	);

	const trace = session_trace(db, 's1');
	const [first] = trace.prompts[0].runs;
	const [second] = trace.prompts[1].runs;

	expect(first.spans[1]).toMatchObject({
		kind: 'check',
		name: 'check',
		failed: true,
		duration_ms: 1000,
		exit_code: 1,
		started_at: 300,
		ended_at: 1300,
	});
	expect(first.reverted).toBe('undo');
	expect(second.spans[1].failed).toBe(false);
	expect(second.reverted).toBeNull();
	expect(span_detail(db, 's1', first.spans[1].id)).toMatchObject({
		kind: 'check',
		arguments: 'pnpm test',
		output: 'boom',
		error_text: 'boom',
	});
});

test('a conversation records undo and rewind through the observed model', async () => {
	const { db, store } = open();
	let n = 0;

	const model: ChatModel = {
		async reply({ on_event, on_change }) {
			on_event(request);
			await on_change!({
				path: 'a.ts',
				old_text: n === 0 ? 'zero' : `v${n}`,
				new_text: `v${++n}`,
			});
		},
	};

	const chat: Conversation = new Conversation({
		model: observe_model(
			model,
			{ observability: store },
			{
				workspace: '/w',
				session: () => 's1',
				messages: () => chat.messages,
			},
		),
		writer: memory_writer({ 'a.ts': 'zero' }).writer,
	});

	await chat.send('one');
	await chat.send('two');
	await chat.undo();
	await chat.rewind(0, { files: false });

	expect(turns(db)).toEqual([
		{ turn_ordinal: 0, check_outcome: 'none', reverted: 1 },
		{ turn_ordinal: 1, check_outcome: 'none', reverted: 1 },
	]);
	expect(
		rows(
			db,
			"SELECT turn_ordinal, payload_json FROM events WHERE type = 'revert' ORDER BY id",
		).map((r) => [
			r.turn_ordinal,
			JSON.parse(String(r.payload_json)).kind,
		]),
	).toEqual([
		[1, 'undo'],
		[0, 'rewind'],
		[1, 'rewind'],
	]);
});

test('late checks and reverts keep the turn on its original day, and revert-only rows are ignored', () => {
	const day_ms = 86_400_000;
	const monday = Date.UTC(2026, 0, 5, 12);
	let clock = monday;
	const { db, store } = open(() => clock);

	store.record(where, 0, {
		...request,
		started_at: monday - 4000,
		ended_at: monday,
	});
	store.end_turn();

	clock = monday + 2 * day_ms;
	store.record_outcome(where, 0, revert('undo'));
	store.record_outcome(
		where,
		0,
		check({
			started_at: monday + 3 * day_ms,
			ended_at: monday + 3 * day_ms + 1000,
		}),
	);

	expect(
		rows(
			db,
			'SELECT started_at, ended_at, check_outcome, reverted FROM turn_spans',
		),
	).toEqual([
		{
			started_at: monday - 4000,
			ended_at: monday,
			check_outcome: 'failed',
			reverted: 1,
		},
	]);

	const range = { from: 0, to: monday + 10 * day_ms };
	expect(store.overview(range).days).toMatchObject([
		{ day: '2026-01-05', turns: 1 },
	]);
	expect(
		store.overview({ from: monday + 2 * day_ms - 1, to: range.to })
			.totals.turns,
	).toBe(0);

	db.exec("DELETE FROM events WHERE type IN ('request', 'check')");
	expect(rows(db, 'SELECT * FROM turn_spans')).toEqual([]);
	expect(store.overview(range).totals.turns).toBe(0);
	expect(session_trace(db, 's1').prompts).toEqual([]);
});
