import { Conversation } from '@svarness/core';
import type { ChatModel } from '@svarness/domain';
import {
	observe_model,
	open_observability,
	open_observability_database,
} from '@svarness/store';
import { rows, tool_end, tool_start } from '@svarness/store/testing';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, test } from 'vite-plus/test';
import { log_redactor } from './observe.ts';

const failing: ChatModel = {
	async reply({ on_event }) {
		on_event(tool_start('c1', 'run_command'));
		on_event(
			tool_end({
				name: 'run_command',
				ended_at: 1400,
				is_error: true,
				result_bytes: 60,
				detail: {
					arguments: JSON.stringify({
						command: 'pnpm test',
						token: 'ghp_abcdefghijklmnopqrstuvwxyz0123456789',
					}),
					exit_code: 1,
					output: 'Exit code 1.\n\nerror: cannot find module "x"',
				},
			}),
		);
		on_event({ type: 'text', delta: 'it failed' });
	},
};

function observed(model: ChatModel) {
	const db = open_observability_database(':memory:');

	const observability = open_observability(db, {
		redact: log_redactor(undefined, undefined),
	});

	const chat: Conversation = new Conversation({
		model: observe_model(
			model,
			{ observability },
			{
				workspace: '/w',
				session: () => 'session-1',
				messages: () => chat.messages,
			},
		),
	});

	return { db, chat };
}

test('a failing tool call reaches the events table with its arguments and error text', async () => {
	const { db, chat } = observed(failing);
	await chat.send('run the tests');

	const [row] = rows(db, 'SELECT * FROM tool_spans');

	expect(row).toMatchObject({
		session_id: 'session-1',
		turn_ordinal: 0,
		call_id: 'c1',
		tool_name: 'run_command',
		is_error: 1,
		exit_code: 1,
		duration_ms: 400,
	});
	expect(String(row.error_text)).toContain('cannot find module');
	const payload = String(row.payload_json);
	expect(payload).toContain('pnpm test');
	expect(payload).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz');

	expect(
		JSON.stringify(chat.messages.at(-1)?.telemetry),
	).not.toContain('pnpm test');
});

test('turn ordinals follow the user messages', async () => {
	const { db, chat } = observed(failing);
	await chat.send('one');
	await chat.send('two');

	const turns = rows(
		db,
		'SELECT turn_ordinal FROM turn_spans ORDER BY started_at, turn_ordinal',
	);

	expect(turns.map((r) => r.turn_ordinal)).toEqual([0, 1]);
});

test('events after a steering message land under the ordinal telemetry uses', async () => {
	const { db, chat } = observed({
		async reply({ on_event, steer }) {
			await sleep(1);
			on_event(tool_end({ call_id: 'before' }));
			steer?.();
			on_event(tool_end({ call_id: 'after' }));
		},
	});

	const sending = chat.send('first');
	chat.enqueue('and this', undefined, 'steer');
	await sending;

	const events = rows(
		db,
		'SELECT call_id, turn_ordinal FROM tool_spans ORDER BY sequence',
	);

	const filed = (call_id: string) => {
		const index = chat.messages.findIndex((m) =>
			m.telemetry?.tools.some((t) => t.call_id === call_id),
		);

		return (
			chat.messages
				.slice(0, index + 1)
				.filter((m) => m.role === 'user').length - 1
		);
	};

	expect(events.map((e) => e.turn_ordinal)).toEqual([0, 1]);

	expect(events.map((e) => e.turn_ordinal)).toEqual([
		filed('before'),
		filed('after'),
	]);
	expect(
		db.prepare('SELECT turn_id FROM turn_spans').all(),
	).toHaveLength(2);
});
