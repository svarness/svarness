import { open_observability } from '@svarness/observability';
import { open_database } from '@svarness/sqlite';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import { eval_redactor } from './observe.ts';
import { results_schema } from './results.ts';
import { default_run_options, run_all, run_attempt } from './run.ts';
import {
	done,
	scripted_source,
	type ScriptStep,
} from './scripted.ts';
import { temp_case } from './test/cases.ts';

const eval_case = await temp_case();

const failing_read: ScriptStep = {
	type: 'calls',
	calls: [
		{
			type: 'toolCall',
			id: 'c1',
			name: 'read',
			arguments: { path: 'missing-sk-live-123456.js' },
		},
	],
};

function observed(redact = (text: string) => text) {
	const db = open_database(':memory:');
	const store = open_observability(db, { redact });

	return {
		db,
		options: {
			...default_run_options,
			observation: { store, eval_run_id: 'run-1', suite: 'project' },
		},
	};
}

type Row = Record<string, string | number | null>;

test('a tool error lands in events under the attempt, with its labels', async () => {
	const { db, options } = observed();

	const record = await run_attempt(
		eval_case,
		2,
		scripted_source('script/bad', [failing_read, done]),
		options,
	);

	expect(record.session_id).toBeTruthy();

	const events = db
		.prepare<Row, [string]>(
			`SELECT e.tool_name, e.is_error, e.error_text, l.eval_run_id, l.suite,
				l.case_name, l.attempt, l.model
			FROM events e JOIN eval_runs l ON l.session_id = e.session_id
			WHERE e.session_id = ? AND e.type = 'tool_end'`,
		)
		.all(record.session_id!);

	expect(events).toHaveLength(1);

	expect(events[0]).toMatchObject({
		tool_name: 'read',
		is_error: 1,
		eval_run_id: 'run-1',
		suite: 'project',
		case_name: 'scratch',
		attempt: 2,
		model: 'script/bad',
	});
	expect(events[0].error_text).toBeTruthy();

	expect(
		db
			.prepare<Row, [string]>(
				"SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'request'",
			)
			.get(record.session_id!),
	).toEqual({ n: 2 });
});

test('every attempt has its own session, and the run id is shared', async () => {
	const { db, options } = observed();

	const records = await run_all(
		[eval_case],
		[scripted_source('script/a', [done])],
		2,
		options,
	);

	const ids = records.map((record) => record.session_id ?? '');
	expect(new Set(ids).size).toBe(2);

	expect(
		db
			.prepare<Row, []>('SELECT DISTINCT eval_run_id FROM eval_runs')
			.all(),
	).toEqual([{ eval_run_id: 'run-1' }]);

	expect(
		db
			.prepare<Row, []>(
				'SELECT session_id FROM eval_runs ORDER BY attempt',
			)
			.all()
			.map((row) => row.session_id),
	).toEqual(ids);
});

test('stored text is redacted', async () => {
	const { db, options } = observed((text) =>
		text.replaceAll('sk-live-123456', '[redacted]'),
	);

	await run_attempt(
		eval_case,
		1,
		scripted_source('script/bad', [failing_read, done]),
		options,
	);

	const stored = db
		.prepare<Row, []>('SELECT payload_json, error_text FROM events')
		.all()
		.map((row) => `${row.payload_json}${row.error_text}`)
		.join('\n');

	expect(stored).not.toContain('sk-live-123456');
	expect(stored).toContain('[redacted]');
});

test('the eval redactor masks keys in the credential file', () => {
	const dir = mkdtempSync(join(tmpdir(), 'eval-auth-'));

	try {
		const path = join(dir, 'auth.json');

		writeFileSync(
			path,
			JSON.stringify({
				openai: { type: 'api_key', key: 'stored-key-abcdef-1' },
			}),
		);

		const redact = eval_redactor(path);

		expect(redact('using stored-key-abcdef-1 now')).not.toContain(
			'stored-key-abcdef-1',
		);
		expect(redact('nothing secret')).toBe('nothing secret');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test('a run without a store still records its session id', async () => {
	const record = await run_attempt(
		eval_case,
		1,
		scripted_source('script/a', [done]),
	);

	expect(record.session_id).toBeTruthy();
});

test('a results file without session ids still loads', () => {
	const old = {
		version: 1,
		started_at: '2026-01-01T00:00:00.000Z',
		attempts: 1,
		models: ['p/m'],
		runs: [
			{
				case: 'c',
				attempt: 1,
				model: 'p/m',
				checks: [{ name: 'x', passed: true, exit_code: 0 }],
				passed: true,
				rounds: 1,
				input_tokens: 1,
				output_tokens: 1,
				cache_read_tokens: 0,
				cache_write_tokens: 0,
				cost_usd: 0,
				duration_ms: 1,
			},
		],
	};

	expect(
		v.parse(results_schema, old).runs[0].session_id,
	).toBeUndefined();
});
