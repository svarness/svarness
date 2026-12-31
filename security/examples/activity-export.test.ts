import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { log_redactor } from '../../packages/app/src/observe.ts';
import { ToolFailure } from '../../packages/core/src/tool-failure.ts';
import type {
	ReplyEvent,
	WorkspaceTools,
} from '../../packages/domain/src/index.ts';
import { finished_tool } from '../../packages/model/src/request/events.ts';
import { tool_call } from '../../packages/model/src/test/tool-reply.ts';
import {
	run_call,
	tool_result_text,
} from '../../packages/model/src/tools/dispatch.ts';
import {
	open_observability,
	open_observability_database,
} from '../../packages/store/src/observability/index.ts';
import {
	request_event,
	tool_start,
} from '../../packages/store/src/observability/test/tool.ts';

const script = fileURLToPath(
	new URL('activity-export.ts', import.meta.url),
);

const sample = new URL('activity-export.jsonl', import.meta.url);

await test('export completions, then repeat after pruning the fixture', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'activity-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const path = join(dir, 'fixture.db');
	using db = open_observability_database(path);
	let now = 1000;

	const store = open_observability(db, {
		redact: log_redactor(undefined, undefined),
		days: 1,
		now: () => now,
	});

	const fake = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
	const where = { workspace: '/private/fixture', session_id: fake };
	const record = (event: ReplyEvent) => store.record(where, 0, event);

	const tools: WorkspaceTools = {
		list: async () => assert.fail('Unexpected list'),
		codemode: async () => assert.fail('Unexpected codemode'),
		async read(name) {
			if (name.startsWith('missing'))
				throw new ToolFailure(`not found ${fake}`);

			return `benign output ${fake}`;
		},
	};

	record(request_event(900, now));

	for (const [id, end] of [
		['found', 1200],
		['missing', 1500],
	] as const) {
		const call = tool_call(id, 'read', { path: `${id}/${fake}` });

		const { result, display } = await run_call(
			call,
			{
				messages: [],
				signal: new AbortController().signal,
				on_event: record,
			},
			(name) => record(tool_start(id, name)),
			tools,
		);

		assert.equal(result.isError, id === 'missing');
		assert.ok(tool_result_text(result).includes(fake));
		const event = finished_tool(call, now, result, display);
		assert.equal(event.type, 'tool_end');
		record({ ...event, ended_at: end });
		now = end;
	}

	record(request_event(now, 1600));
	store.end_turn(where);

	const details = db
		.prepare<{ payload_json: string; error_text: string | null }>(
			'SELECT payload_json, error_text FROM tool_spans ORDER BY id',
		)
		.all();

	assert.ok(!JSON.stringify(details).includes(fake));
	assert.match(details[0].payload_json, /benign output \[REDACTED/);
	assert.match(details[1].error_text ?? '', /not found \[REDACTED/);

	const read = () =>
		execFileSync(process.execPath, [script, path, '1000', '1600'], {
			encoding: 'utf8',
		});

	const exported = read();
	assert.ok(!exported.includes(fake));
	assert.equal(exported, readFileSync(sample, 'utf8'));
	assert.equal(store.event_total(), 6);
	now = 1600 + 86_400_001;
	assert.equal(store.prune(), 6);
	assert.equal(read(), '');
});
