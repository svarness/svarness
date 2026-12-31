import { request_record } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import type { ChatMessage, RequestRecord } from '../index.ts';
import {
	context_consumption,
	context_meter,
	last_request,
	request_context,
} from './context-meter.ts';

test('a saved span can have missing cache counts', () => {
	expect(
		request_context({
			input_tokens: 12,
			cache_read_tokens: null,
			cache_write_tokens: 3,
		}),
	).toBe(15);
});

const request = request_record({
	ended_at: 1,
	input_tokens: 1000,
	output_tokens: 50,
	context_window: 10_000,
});

const reply = (...requests: RequestRecord[]): ChatMessage => ({
	role: 'assistant',
	text: '',
	telemetry: { requests, tools: [] },
});

test('no request, or an unknown window, shows no meter', () => {
	expect(context_meter([])).toBeUndefined();
	expect(
		context_meter([{ role: 'user', text: 'hi' }]),
	).toBeUndefined();

	expect(
		context_meter([reply(request_record({ input_tokens: 1000 }))]),
	).toBeUndefined();
});

test('the compaction estimate lasts until a later request', () => {
	const compaction = { created_at: 1, tokens_after: 125 };

	expect(context_consumption(undefined, compaction)).toEqual({
		used: 125,
		timestamp: 1,
		estimated: true,
		window: undefined,
	});
	expect(context_consumption(request, compaction)).toMatchObject({
		used: 125,
		estimated: true,
		window: 10_000,
	});
	expect(
		context_consumption({ ...request, ended_at: 2 }, compaction),
	).toMatchObject({ used: 1000, timestamp: 2, estimated: false });
});

test('the meter adds input, cache read and cache write', () => {
	const meter = context_meter([
		reply({
			...request,
			input_tokens: 100,
			cache_read_tokens: 3000,
			cache_write_tokens: 900,
		}),
	]);

	expect(meter).toEqual({
		used: 4000,
		window: 10_000,
		percent: 40,
		warn: false,
	});
});

test('it warns from 80 percent, before the rounded figure shows it', () => {
	const at = (input_tokens: number) =>
		context_meter([reply({ ...request, input_tokens })]);

	expect(at(7999)?.warn).toBe(false);
	expect(at(8000)?.warn).toBe(true);
	expect(at(7960)).toMatchObject({ percent: 80, warn: false });
});

test('the meter skips failed requests and requests with no input', () => {
	const failed = { ...request, error: 'Request failed.' };

	const messages = [
		reply({ ...request, input_tokens: 2000 }),
		reply({ ...request, input_tokens: 3000 }, failed),
		reply({ ...request, input_tokens: 0 }),
	];

	expect(last_request(messages)?.input_tokens).toBe(3000);
	expect(context_meter(messages)?.used).toBe(3000);
});
