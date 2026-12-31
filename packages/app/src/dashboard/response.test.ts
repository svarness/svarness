import { Conversation } from '@svarness/core';
import { request_record } from '@svarness/domain/testing';
import { max_payload_chars, observe_model } from '@svarness/store';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { test_stores } from '../test/stores.ts';
import { dashboard_response, dashboard_trace } from './response.ts';

const where = { workspace: '/w', session_id: 's' };

const request = request_record({
	started_at: 5,
	ended_at: 6,
	provider: 'example',
	model: 'alias',
	stop_reason: 'stop',
	input_tokens: 1,
	output_tokens: 2,
});

function fixture(requests = [request]) {
	const stores = test_stores({
		redact: (text) => text.replaceAll('secret', 'masked'),
	});

	const log = stores.observability;

	for (const r of requests)
		log.record(where, 0, { type: 'request', ...r });
	log.end_turn();
	stores.history.save('/w', 's', [
		{ role: 'user', text: 'private prompt' },
		{
			role: 'assistant',
			text: `secret ${'x'.repeat(max_payload_chars)}`,
			thinking: { text: 'private thinking', started_at: 5 },
		},
	]);

	return {
		stores,
		log,
		read: () => dashboard_response(stores, 's', 1),
	};
}

test('the dashboard masks and caps only visible response text without adding it to the log', () => {
	const { read, log } = fixture();
	const response = read();
	expect(response?.assistant_response?.startsWith('masked ')).toBe(
		true,
	);
	expect(response?.assistant_response).toHaveLength(
		max_payload_chars,
	);
	expect(response?.truncated).toBe(true);
	expect(JSON.stringify(response)).not.toMatch(/secret|private/);
	expect(JSON.stringify(log.span('s', 1))).not.toContain('masked');
	expect(log.search_events('s', 'masked')).toEqual([]);
	log.redact = () => {
		throw new Error('secret');
	};

	expect(read()?.assistant_response).toBeUndefined();
});

test('a rewind never substitutes the next saved reply, even with the same timestamps', () => {
	const { log, read } = fixture();
	log.record_outcome(where, 0, {
		type: 'revert',
		kind: 'rewind',
		files: false,
		reverted: 0,
		stale: 0,
		failed: 0,
	});
	expect(read()?.assistant_response).toBeUndefined();
	log.record(where, 0, { type: 'request', ...request });
	expect(read()?.assistant_response).toBeUndefined();
});

test('multi-request turns without a response hash cannot identify a response', () => {
	expect(
		fixture([request, request]).read()?.assistant_response,
	).toBeUndefined();
});

test('a multi-hop turn shows only the visible text from the selected request, live and after save', async () => {
	const { stores, log } = fixture();
	const session = 'multi';

	const model = observe_model(
		{
			async reply({ on_event, on_prompt }) {
				on_prompt?.('System secret');
				on_event({ type: 'thinking', delta: 'not visible' });
				on_event({ type: 'text', delta: 'first secret' });
				on_event({
					type: 'request',
					...request,
					stop_reason: 'toolUse',
				});
				on_event({ type: 'text', delta: '\n\nsecond' });
				on_event({
					type: 'request',
					...request,
					started_at: 7,
					ended_at: 8,
				});
			},
		},
		stores,
		{
			workspace: '/w',
			session: () => session,
			messages: () => chat.messages,
		},
	);

	const chat: Conversation = new Conversation({ model });
	onTestFinished(() => chat.dispose());
	await chat.send('prompt');
	const [a, b] = log.trace(session).events;
	expect(log.prompt_preview(session)).toBe('System masked');
	expect(log.prompt_preview('s')).toBeUndefined();
	expect(log.search_events(session, 'System')).toEqual([]);
	expect(
		dashboard_response(stores, session, a.id, chat)
			?.assistant_response,
	).toBe('first masked');
	stores.history.save('/w', session, chat.messages);
	expect(
		dashboard_response(stores, session, b.id)?.assistant_response,
	).toBe('second');
	expect(JSON.stringify(log.event(session, a.id))).not.toMatch(
		/first|secret|not visible/,
	);
});

test('trace and span detail link only agents started by this call', () => {
	const { stores, log } = fixture();
	log.record(where, 1, {
		type: 'tool_start',
		name: 'spawn',
		call_id: 'child',
	});
	stores.history.save_agent('/w', 's', 'agent', 'test', [], 'child');
	const trace = dashboard_trace(stores, 's');
	expect(trace.prompts[1].runs[0].spans[0].child_sessions).toEqual([
		'agent',
	]);
	expect(dashboard_response(stores, 's', 2)?.child_sessions).toEqual([
		'agent',
	]);
	expect(dashboard_response(stores, 's', 1)?.child_sessions).toEqual(
		[],
	);
});
