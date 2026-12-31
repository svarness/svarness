import type {
	ChatMessage,
	ChatModel,
	SideRequest,
} from '@svarness/domain';
import { request_record, until } from '@svarness/domain/testing';
import { describe, expect, test } from 'vite-plus/test';
import { Conversation } from './conversation.svelte.ts';
import { SideRequests } from './side-requests.ts';

const record = request_record({
	started_at: 1,
	ended_at: 2,
	input_tokens: 10,
	output_tokens: 2,
	cost_usd: 0.001,
});

const exchange: ChatMessage[] = [
	{ role: 'user', text: 'why is it slow' },
	{ role: 'assistant', text: 'the query is unbounded' },
];

describe('SideRequests', () => {
	test('tells listeners each request with what it was for', () => {
		const side = new SideRequests({ reply: async () => {} });
		const seen: SideRequest[] = [];
		const stop = side.on_request((r) => seen.push(r));
		side.recorder('suggestion')(record);
		side.recorder('naming')(record);
		stop();
		side.recorder('naming')(record);

		expect(seen.map((r) => r.kind)).toEqual(['suggestion', 'naming']);
		expect(seen[0]).toMatchObject(record);
	});

	test('names through the model and records the request as naming', async () => {
		const model: ChatModel = {
			reply: async () => {},
			async name({ record: report, messages, signal }) {
				report?.(record);
				expect(signal.aborted).toBe(false);

				return `named-${messages.length}`;
			},
		};

		const side = new SideRequests(model);
		const seen: SideRequest[] = [];
		side.on_request((r) => seen.push(r));

		expect(side.can_name).toBe(true);
		expect(
			await side.name(exchange, new AbortController().signal),
		).toBe('named-2');
		expect(seen.map((r) => r.kind)).toEqual(['naming']);
	});

	test('a model without a name offers none', async () => {
		const side = new SideRequests({ reply: async () => {} });

		expect(side.can_name).toBe(false);
		expect(
			await side.name(exchange, new AbortController().signal),
		).toBeUndefined();
	});

	test('a suggestion the conversation asks for is reported as a suggestion', async () => {
		const chat = new Conversation({
			model: {
				async reply({ on_event }) {
					on_event({ type: 'text', delta: 'answer' });
				},
				async suggest({ record: report }) {
					report?.(record);

					return 'add an index';
				},
			},
		});

		const seen: SideRequest[] = [];
		chat.side.on_request((r) => seen.push(r));
		await chat.send('why is it slow');
		await until(() => chat.suggestion === 'add an index');

		expect(seen.map((r) => r.kind)).toEqual(['suggestion']);
		expect(
			chat.messages.flatMap((m) => m.telemetry?.requests ?? []),
		).toEqual([]);
		chat.dispose();
	});
});
