import type { RequestRecord } from '@svarness/domain';
import { request_record } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import { count_rows } from '../db.ts';
import {
	open_observability,
	open_observability_database,
} from './index.ts';
import { request_event, tool_end } from './test/tool.ts';

const req = (
	n: number,
	overrides: Partial<RequestRecord> = {},
): RequestRecord => ({
	provider: 'openai',
	model: 'm',
	started_at: 1000 * n,
	ended_at: 1000 * n + 500,
	stop_reason: 'stop',
	input_tokens: 100,
	output_tokens: 10,
	cache_read_tokens: 5,
	cache_write_tokens: 0,
	cost_usd: 0.25,
	...overrides,
});

const tool_call = (
	n: number,
	name: string,
	is_error = false,
	duration = 100,
) =>
	tool_end({
		call_id: `c${n}`,
		name,
		started_at: 1000 * n,
		ended_at: 1000 * n + duration,
		is_error,
		result_bytes: 42,
	});

function open() {
	const db = open_observability_database(':memory:');
	const store = open_observability(db, { redact: (t) => t });

	return { db, store };
}

test('usage sums completed turns, requests, direct tools, tokens, cost and duration', () => {
	const { db, store } = open();
	using _ = db;

	const s = { workspace: 'w', session_id: 's' };
	store.record(s, 0, { type: 'request', ...req(1) });
	store.record(s, 0, { type: 'request', ...req(2) });
	store.record(s, 0, tool_call(1, 'read'));
	store.record(s, 0, tool_call(2, 'read', true));
	store.record(s, 0, tool_call(3, 'list'));
	store.end_turn(s);

	store.record(s, 1, { type: 'request', ...req(9) });
	store.end_turn(s);

	const other = { workspace: 'w', session_id: 'other' };
	store.record(other, 0, tool_call(1, 'x'));
	store.end_turn(other);

	expect(store.usage('w', 's')).toEqual({
		totals: {
			turns: 2,
			requests: 3,
			tools: 3,
			tool_errors: 1,
			input_tokens: 300,
			output_tokens: 30,
			cache_read_tokens: 15,
			cost_usd: 0.75,
			duration_ms: 2100 + 500,
		},
		tools: [
			{ name: 'read', calls: 2, errors: 1, avg_ms: 100 },
			{ name: 'list', calls: 1, errors: 0, avg_ms: 100 },
		],
	});
	expect(store.usage('w').totals.turns).toBe(3);
	expect(store.usage('w', 'other').totals.requests).toBe(0);
	expect(store.usage('elsewhere').totals.turns).toBe(0);
});

test('ranks all selected calls before the cutoff and averages by call', () => {
	const { db, store } = open();
	using _ = db;

	for (const session of ['parent', 'agent']) {
		const where = { workspace: 'w', session_id: session };
		const names = ['a', 'b', 'c', 'd', 'e'];

		for (const name of names)
			for (const n of [1, 2, 3, 4])
				store.record(where, 0, tool_call(n, session + name));

		if (session === 'parent') {
			store.record(where, 0, tool_call(1, 'read'));
			store.record(where, 0, tool_call(2, 'read', true));
		} else {
			for (const n of [1, 2, 3])
				store.record(where, 0, tool_call(n, 'read', false, 201));
		}

		store.end_turn(where);
	}

	const other = { workspace: 'w', session_id: 'other' };
	store.record(other, 0, { type: 'request', ...req(1) });
	store.end_turn(other);

	const elsewhere = { workspace: 'elsewhere', session_id: 'agent' };
	store.record(elsewhere, 0, { type: 'request', ...req(1) });
	store.end_turn(elsewhere);

	const { tools, totals, agents } = store.usage('w', 'parent', [
		{ id: 'empty', name: 'idle' },
		{ id: 'agent', name: 'worker' },
	]);

	expect(agents).toMatchObject([
		{ name: 'idle', turns: 0, tools: 0 },
		{ name: 'worker', turns: 1, tools: 23 },
	]);
	expect(tools).toHaveLength(5);
	expect(tools[0]).toEqual({
		name: 'read',
		calls: 5,
		errors: 1,
		avg_ms: 161,
	});
	expect(totals).toMatchObject({
		turns: 2,
		tools: 45,
		tool_errors: 1,
	});
});

test('side requests add to token and cost totals, are listed by kind and survive forget', () => {
	const { db, store } = open();
	using _ = db;

	const s = { workspace: 'w', session_id: 's' };
	store.record(s, 0, { type: 'request', ...req(1) });
	store.record(s, 0, { type: 'request', ...req(2) });
	store.end_turn(s);

	const side_req = req(5, { cost_usd: 0.01 });
	store.record_side('w', 's', 'suggestion', side_req);
	store.record_side('w', 's', 'suggestion', side_req);
	store.record_side('w', 's', 'naming', side_req);
	store.record_side('w', 'other', 'naming', side_req);

	const usage = store.usage('w', 's');
	expect(usage.totals.input_tokens).toBe(500);
	expect(usage.totals.output_tokens).toBe(50);
	expect(usage.totals.cache_read_tokens).toBe(25);
	expect(usage.totals.cost_usd).toBeCloseTo(0.53);
	expect(usage.totals.requests).toBe(2);
	expect(usage.totals.turns).toBe(1);
	expect(usage.side?.map((k) => [k.kind, k.requests])).toEqual([
		['naming', 1],
		['suggestion', 2],
	]);
	expect(usage.side?.[1].cost_usd).toBeCloseTo(0.02);
	expect(store.usage('w').side?.[0].requests).toBe(2);

	store.forget('w', 's', 0);
	expect(store.usage('w', 's').side).toHaveLength(2);
	expect(store.usage('w', 's').totals.requests).toBe(0);
	expect(store.usage('w', 's').totals.cost_usd).toBeCloseTo(0.03);
	expect(store.usage('w', 'none').side).toBeUndefined();

	store.remove_session('w', 's');
	expect(store.usage('w', 's').side).toBeUndefined();
	expect(store.usage('w', 's').totals.cost_usd).toBe(0);
});

test('model costs and cache writes group main and side requests only in the selected sessions', () => {
	const { db, store } = open();
	using _ = db;

	const s = { workspace: 'w', session_id: 's' };
	store.record(s, 0, {
		type: 'request',
		...req(1, { cache_write_tokens: 7 }),
	});
	store.record(s, 0, {
		type: 'request',
		...req(2, { provider: 'other' }),
	});
	store.end_turn(s);

	store.record_side(
		'w',
		'agent',
		'naming',
		req(5, { cost_usd: 0.01, cache_write_tokens: 5 }),
	);
	store.record_side(
		'w',
		'unrelated',
		'suggestion',
		req(5, { cost_usd: 0.01 }),
	);
	store.record_side(
		'elsewhere',
		's',
		'naming',
		req(5, { cost_usd: 0.01 }),
	);

	const agents = [{ id: 'agent', name: 'worker' }];
	const report = store.usage('w', 's', agents, 'by_model');
	expect(report.agents).toMatchObject([
		{ name: 'worker', turns: 0, cost_usd: 0.01 },
	]);
	expect(report.models).toEqual([
		{
			provider: 'openai',
			model: 'm',
			cost_usd: 0.26,
			cache_write_tokens: 12,
		},
		{
			provider: 'other',
			model: 'm',
			cost_usd: 0.25,
			cache_write_tokens: 0,
		},
	]);
});

test('forget drops only the given turn and later ones, and only_request identifies single-request turns', () => {
	const { db, store } = open();
	using _ = db;

	const s = { workspace: 'w', session_id: 's' };
	store.record(s, 0, request_event(10, 20));
	store.end_turn(s);
	store.record(s, 1, request_event(30, 40));
	store.record(s, 1, request_event(50, 60));
	store.end_turn(s);

	expect(store.only_request('w', 's', 0)).toEqual({
		started_at: 10,
		ended_at: 20,
		provider: 'p',
		model: 'm',
	});
	expect(store.only_request('w', 's', 1)).toBeUndefined();
	expect(store.only_request('w', 's', 2)).toBeUndefined();

	store.forget('w', 's', 1);
	expect(store.usage('w', 's').totals).toMatchObject({
		turns: 1,
		requests: 1,
	});
	expect(count_rows(db, 'events')).toBe(1);
});

test('a failed side request is recorded with its error and active turns are excluded from usage until end_turn', () => {
	const { db, store } = open();
	using _ = db;

	const s = { workspace: 'w', session_id: 's' };
	store.record(s, 0, {
		type: 'request',
		...request_record({ cost_usd: 0.5 }),
	});
	store.record(s, 0, tool_call(1, 'read'));
	// Active turn has flushed due to tool_end, but end_turn has not been called yet.
	expect(store.usage('w', 's').totals).toMatchObject({
		turns: 0,
		requests: 0,
		tools: 0,
	});

	store.end_turn(s);
	expect(store.usage('w', 's').totals).toMatchObject({
		turns: 1,
		requests: 1,
		tools: 1,
	});

	store.record_side(
		'w',
		's',
		'naming',
		request_record({ error: 'Request failed.' }),
	);
	expect(
		db
			.prepare("SELECT * FROM events WHERE type = 'side_request'")
			.get(),
	).toMatchObject({
		type: 'side_request',
		tool_name: 'naming',
		is_error: 1,
		error_text: 'Request failed.',
	});
});
