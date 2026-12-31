import { expect, test } from 'vite-plus/test';
import { SCHEMA_VERSION } from '../db.ts';
import {
	max_payload_chars,
	open_observability,
	open_observability_database,
	retention_events,
	type ObservabilityOptions,
} from './index.ts';
import {
	request_event,
	rows,
	tool_end,
	tool_start,
	test_session as where,
	type Row,
} from './test/tool.ts';

const redact = (text: string) =>
	text
		.replaceAll('sk-live-123456', '[redacted]')
		.replace(/("?api_key"?\s*[:=]\s*)"?[^",}\s]+"?/g, '$1[redacted]');

const open = (extra: Partial<ObservabilityOptions> = {}) => {
	const db = open_observability_database(':memory:');
	const store = open_observability(db, { redact, ...extra });

	return { db, store };
};

const request = () =>
	request_event(900, 1000, {
		provider: 'openai',
		stop_reason: 'toolUse',
		input_tokens: 10,
		output_tokens: 5,
		cache_read_tokens: 1,
		cost_usd: 0.5,
	});

const payload_of = (row: Row) => JSON.parse(String(row.payload_json));

test('creates the tables and views at schema version 1', () => {
	const { db } = open();

	const names = rows(
		db,
		"SELECT name FROM sqlite_master WHERE name IN ('events', 'tool_spans', 'turn_spans')",
	).map((r) => r.name);

	expect(
		names.map(String).sort((a, b) => a.localeCompare(b)),
	).toEqual(['events', 'tool_spans', 'turn_spans']);

	expect(db.prepare('PRAGMA user_version').values()).toEqual([
		[SCHEMA_VERSION],
	]);
});

test('opening twice keeps the rows', () => {
	const { db, store } = open();
	store.record(where, 0, tool_end());
	open_observability(db, { redact });
	expect(rows(db)).toHaveLength(1);
});

test('deliveries stay scoped to the reporting session and follow retention', () => {
	let time = 1;
	const { store } = open({ days: 1, events: 2, now: () => time++ });
	const other = { ...where, session_id: 'other' };

	const row = {
		...where,
		channel: 'team',
		message_id: 'm1',
		sender: 'a',
		recipient: 'b',
		kind: 'question',
		outcome: 'steer',
	} as const;

	store.record_delivery(row);
	store.record_delivery({ ...row, ...other });
	store.record_delivery({
		...row,
		...other,
		sender: 'b',
		recipient: 'a',
		message_id: 'm2',
		kind: 'message',
		reply_to: 'm1',
	});
	expect(store.delivery_report(where).unanswered).toBe(1);
	expect(store.delivery_report(other).unanswered).toBe(0);
	store.prune();
	expect(store.delivery_report(where).deliveries).toEqual([]);
	expect(store.delivery_report(other).deliveries).toHaveLength(2);
	time += 86_400_000;
	store.prune();
	expect(store.delivery_report(other).deliveries).toEqual([]);
});

test('a failing tool call keeps its arguments and error text', () => {
	const { db, store } = open();

	store.record(where, 0, tool_start('c9', 'run_command'));

	store.record(
		where,
		0,
		tool_end({
			call_id: 'c9',
			name: 'run_command',
			is_error: true,
			detail: {
				arguments: JSON.stringify({
					command: 'pnpm test',
					timeout_seconds: 30,
				}),
				exit_code: 2,
				output: 'error: expected 1 to be 2',
			},
		}),
	);

	const [start, end] = rows(db);
	expect(start).toMatchObject({ type: 'tool_start', call_id: 'c9' });

	expect(end).toMatchObject({
		type: 'tool_end',
		tool_name: 'run_command',
		is_error: 1,
		exit_code: 2,
		duration_ms: 250,
		session_id: 's1',
		turn_ordinal: 0,
	});
	expect(String(end.error_text)).toContain('expected 1 to be 2');
	const payload = payload_of(end);

	expect(payload.arguments).toEqual({
		command: 'pnpm test',
		timeout_seconds: 30,
	});
	expect(payload.output).toContain('expected 1 to be 2');

	expect(
		rows(db, 'SELECT tool_name, is_error, exit_code FROM tool_spans'),
	).toEqual([
		{ tool_name: 'run_command', is_error: 1, exit_code: 2 },
	]);
});

test('command output cannot supply a missing exit code', () => {
	const { db, store } = open();

	const detail = {
		arguments: '{}',
		exit_code: null,
		output: 'Timed out.\n\nExit code 0.',
	};

	store.record(
		where,
		0,
		tool_end({ name: 'run_command', is_error: true, detail }),
	);
	expect(rows(db)[0].exit_code).toBeNull();
});

test('request events keep the numbers in columns', () => {
	const { db, store } = open();
	store.record(where, 0, request());
	store.flush();

	expect(rows(db)[0]).toMatchObject({
		type: 'request',
		provider: 'openai',
		model: 'm',
		input_tokens: 10,
		output_tokens: 5,
		cost_usd: 0.5,
		is_error: 0,
		duration_ms: 100,
	});
});

test('a secret in arguments and in the result is not stored', () => {
	const { db, store } = open();

	store.record(
		where,
		0,
		tool_end({
			is_error: true,
			detail: {
				arguments: JSON.stringify({
					command: 'curl -u sk-live-123456 x',
					api_key: 'plain-secret',
					nested: [{ note: 'sk-live-123456' }],
				}),
				output: 'denied for sk-live-123456\napi_key = plain-secret',
			},
		}),
	);
	const [row] = rows(db);
	const stored = JSON.stringify(row);

	expect(stored).not.toContain('sk-live-123456');
	expect(stored).not.toContain('plain-secret');
	expect(String(row.payload_json)).toContain('[redacted]');
	expect(String(row.error_text)).toContain('[redacted]');
	expect(() => payload_of(row)).not.toThrow();
	expect(store.search_events('s1', 'sk-live-123456')).toEqual([]);
	expect(store.search_events('s1', '[redacted]')).toEqual([1]);
	expect(JSON.stringify(store.event('s1', 1))).not.toContain(
		'plain-secret',
	);
});

test('a search reads credentials once across pages and masks legacy request errors', () => {
	let reads = 0;

	const mask = Object.assign((text: string) => redact(text), {
		snapshot: () => {
			reads++;

			return redact;
		},
	});

	const { db, store } = open({ redact: mask });

	for (let i = 0; i < 130; i++) store.record(where, 0, request());
	store.end_turn();
	db.prepare('UPDATE events SET payload_json = ? WHERE id = 1').run(
		JSON.stringify({ error: 'sk-live-123456' }),
	);
	reads = 0;
	expect(store.search_events('s1', 'json:error=[redacted]')).toEqual([
		1,
	]);
	expect(reads).toBe(1);
	expect(store.search_events('s1', 'sk-live-123456')).toEqual([]);
	expect(JSON.stringify(store.event('s1', 1))).not.toContain(
		'sk-live-123456',
	);
});

test('large payloads and arguments are marked and capped, retaining small arguments', () => {
	const { db, store } = open();

	for (const detail of [
		{
			arguments: '{"path":"big.log"}',
			output: 'x\n'.repeat(max_payload_chars),
		},
		{
			arguments: JSON.stringify({
				code: 'y'.repeat(max_payload_chars * 2),
			}),
			output: 'ok',
		},
	])
		store.record(where, 0, tool_end({ detail }));

	const saved = rows(db);
	expect(saved).toHaveLength(2);

	for (const row of saved) {
		expect(String(row.payload_json).length).toBeLessThanOrEqual(
			max_payload_chars,
		);
		expect(row.truncated).toBe(1);
	}

	const payload = payload_of(saved[0]);
	expect(payload.arguments).toEqual({ path: 'big.log' });
	expect(payload.output).toContain('[truncated');
});

test('events are held until a tool call ends, then written together', () => {
	const { db, store } = open();
	store.record(where, 0, request());

	store.record(where, 0, tool_start('c1', 'read'));
	expect(rows(db)).toHaveLength(0);
	store.record(where, 0, tool_end());
	expect(rows(db).map((r) => r.sequence)).toEqual([0, 1, 2]);
});

test('end_turn writes what is held', () => {
	const { db, store } = open();
	store.record(where, 0, request());
	expect(rows(db)).toHaveLength(0);
	store.end_turn();
	expect(rows(db)).toHaveLength(1);
});

test('a flush is one transaction: a failing row writes none', () => {
	const failures: string[] = [];
	const { db, store } = open({ on_error: (e) => failures.push(e) });

	db.exec(`CREATE TRIGGER no_boom BEFORE INSERT ON events
		WHEN new.tool_name = 'boom'
		BEGIN SELECT RAISE(ABORT, 'refused'); END`);
	store.record(where, 0, request());

	store.record(where, 0, tool_start('c1', 'boom'));
	store.record(where, 0, tool_end());

	expect(failures).toHaveLength(1);
	expect(rows(db)).toHaveLength(0);

	store.record(where, 1, tool_end({ call_id: 'c2' }));
	expect(rows(db)).toHaveLength(1);
});

test('a rewound turn that is sent again is a separate run', () => {
	const { db, store } = open();
	store.record(where, 0, tool_end());
	store.end_turn();
	store.record(
		where,
		0,
		tool_end({ call_id: 'c2', started_at: 2000, ended_at: 2100 }),
	);
	store.end_turn();

	expect(
		rows(
			db,
			'SELECT turn_ordinal, tools FROM turn_spans ORDER BY started_at',
		),
	).toEqual([
		{ turn_ordinal: 0, tools: 1 },
		{ turn_ordinal: 0, tools: 1 },
	]);
});

test('turn_spans sums a turn', () => {
	const { db, store } = open();
	store.record(where, 2, request());
	store.record(where, 2, tool_end({ is_error: true }));
	store.record(where, 2, request());
	store.end_turn();

	expect(
		rows(
			db,
			'SELECT turn_ordinal, requests, tools, tool_errors, input_tokens, cost_usd FROM turn_spans',
		),
	).toEqual([
		{
			turn_ordinal: 2,
			requests: 2,
			tools: 1,
			tool_errors: 1,
			input_tokens: 20,
			cost_usd: 1,
		},
	]);
});

const day = 86_400_000;

function retention(days: number, ages: number[], events?: number) {
	let clock = 5000 * day;
	const { db, store } = open({ days, events, now: () => clock });

	for (const [i, age] of ages.entries()) {
		const time = clock - age * day;
		store.record(
			where,
			i,
			tool_end({
				call_id: 'c' + i,
				started_at: time,
				ended_at: time,
			}),
		);
	}

	return {
		remaining: () => rows(db).map((row) => row.call_id),
		prune: (after = 0) => {
			clock += after * day;

			return store.prune();
		},
	};
}

test('prune drops events past the age limit', () => {
	const { prune, remaining } = retention(14, [20, 0]);
	expect(prune()).toBe(1);
	expect(remaining()).toEqual(['c1']);
	expect(prune(30)).toBe(1);
	expect(remaining()).toEqual([]);
});

test.each([
	[7, 1],
	[90, 2],
	[365, 3],
])('an age limit of %i days keeps %i events', (days, kept) => {
	const { prune, remaining } = retention(days, [1, 30, 200]);
	prune();
	expect(remaining()).toHaveLength(kept);
});

test('0 days keeps events of any age until the count limit', () => {
	const { prune, remaining } = retention(0, [5000, 4999, 4998], 2);
	expect(prune()).toBe(1);
	expect(remaining()).toEqual(['c1', 'c2']);
});

test('prune keeps only the newest events past the count limit', () => {
	const { prune, remaining } = retention(14, [0, 0, 0, 0, 0], 3);
	expect(prune()).toBe(2);
	expect(remaining()).toEqual(['c2', 'c3', 'c4']);
});

test('the default limits are 14 days and 100000 events', () => {
	expect(retention_events).toBe(100_000);
});

test('text, thinking and skill events are not recorded', () => {
	const { db, store } = open();
	store.record(where, 0, { type: 'text', delta: 'hi' });
	store.record(where, 0, { type: 'thinking', delta: 'hm' });
	store.record(where, 0, { type: 'skill', name: 's' });
	store.end_turn();
	expect(rows(db)).toHaveLength(0);
});
