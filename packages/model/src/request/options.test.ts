import { type SimpleStreamOptions } from '@svarness/ai';
import { scripted_assistant_message } from '@svarness/ai/testing';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { expect, test } from 'vite-plus/test';
import { scripted_model } from '../test/live-model.ts';
import { request_options, type RequestSettings } from './options.ts';

test('nothing set passes nothing, so the provider defaults stand', () => {
	expect(request_options({}, { maxTokens: 4000 })).toEqual({});
});

test('timeout, retries and reply length become Pi stream options', () => {
	expect(
		request_options(
			{ timeout_ms: 60000, max_retries: 0, max_tokens: 8192 },
			{ maxTokens: 64000 },
		),
	).toEqual({ timeoutMs: 60000, maxRetries: 0, maxTokens: 8192 });
});

test('a reply length above the model limit is the model limit', () => {
	expect(
		request_options({ max_tokens: 32768 }, { maxTokens: 8192 })
			.maxTokens,
	).toBe(8192);
});

test('a proxy goes in the provider env and the fetch the provider uses', () => {
	const options = request_options(
		{ proxy: ' http://localhost:3128 ' },
		{ maxTokens: 1 },
	);

	expect(options.env).toEqual({
		HTTP_PROXY: 'http://localhost:3128',
		HTTPS_PROXY: 'http://localhost:3128',
	});
	expect(options.fetch).toBeInstanceOf(Function);
});

test('model requests go through the proxy when one is set and straight out when not', async () => {
	const seen: string[] = [];

	const proxy = createServer((req, res) => {
		seen.push(`${req.method} ${req.url}`);
		res.end('proxied');
	}).listen(0, '127.0.0.1');

	await once(proxy, 'listening');
	const address = proxy.address();

	if (!(address instanceof Object)) throw new Error('No port.');
	const { port } = address;

	try {
		const set = request_options(
			{ proxy: `http://127.0.0.1:${port}` },
			{ maxTokens: 1 },
		);

		const reply = await set.fetch?.('http://model.invalid/v1/chat', {
			method: 'POST',
			body: '{}',
		});

		expect(await reply?.text()).toBe('proxied');
		expect(seen).toEqual(['POST http://model.invalid/v1/chat']);

		const unset = request_options({}, { maxTokens: 1 });
		expect(unset.fetch).toBeUndefined();
		expect(unset.env).toBeUndefined();

		await expect(
			fetch('http://model.invalid/v1/chat'),
		).rejects.toThrow();
		expect(seen).toHaveLength(1);
	} finally {
		proxy.close();
	}
});

async function seen_options(requests?: () => RequestSettings) {
	let options: SimpleStreamOptions | undefined;

	const model = await scripted_model(
		[
			(_context, stream_options) => {
				options = stream_options;

				return scripted_assistant_message('ok');
			},
		],
		{ requests },
	);

	await model.reply({
		messages: [{ role: 'user', text: 'hi' }],
		signal: new AbortController().signal,
		on_event() {},
	});

	return options;
}

test('a reply is requested with the settings read at that request', async () => {
	const options = await seen_options(() => ({
		timeout_ms: 60000,
		max_retries: 1,
		max_tokens: 1024,
	}));

	expect(options).toMatchObject({
		timeoutMs: 60000,
		maxRetries: 1,
		maxTokens: 1024,
	});
});

test('Pi and request telemetry use the same window without changing the catalogue', async () => {
	const sent: number[] = [];
	const recorded: (number | undefined)[] = [];
	let window: number | undefined = 872_000;

	const model = await scripted_model(
		Array.from(
			{ length: 2 },
			() => (_context, _options, _state, chosen) => {
				sent.push(chosen.contextWindow);

				return scripted_assistant_message('ok');
			},
		),
		{
			context_window: (provider, id) =>
				provider === 'fake' && id === 'plain' ? window : undefined,
		},
	);

	const ask = () =>
		model.reply({
			messages: [{ role: 'user', text: 'hi' }],
			signal: new AbortController().signal,
			on_event(event) {
				if (event.type === 'request')
					recorded.push(event.context_window);
			},
		});

	await ask();
	window = undefined;
	await ask();
	expect(sent).toEqual([872_000, 128_000]);
	expect(recorded).toEqual(sent);
});

test('with no settings a reply sets none of them', async () => {
	const options = await seen_options(undefined);

	expect(options?.timeoutMs).toBeUndefined();
	expect(options?.maxRetries).toBeUndefined();
});
