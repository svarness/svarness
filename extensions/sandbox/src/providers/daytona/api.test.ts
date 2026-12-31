import * as v from 'valibot';
import { expect, test, vi } from 'vite-plus/test';
import {
	DaytonaError,
	daytona_api,
	type DaytonaFetch,
} from './api.ts';
import { daytona_exec, type Toolbox } from './exec.ts';

const reply: DaytonaFetch = async () =>
	new Response(JSON.stringify({ ok: true }));

const schema = v.object({ ok: v.boolean() });

const simple_toolbox = (
	api: ReturnType<typeof daytona_api>,
	base: string,
	token = 'sbx_tok',
): Toolbox => ({
	base,
	request: (method, path, response_schema, options = {}) =>
		api.request(method, path, response_schema, {
			...options,
			base,
			bearer: token,
		}),
	bytes: (method, path, options = {}) =>
		api.bytes(method, path, { ...options, base, bearer: token }),
});

test('only a call that waits for a command goes to the sender with no timeout', async () => {
	const sent: string[] = [];

	const api = daytona_api({
		api_key: 'key',
		fetch: async (url) => {
			sent.push(`fetch ${url.origin}${url.pathname}`);

			return reply(url, {});
		},
		patient_fetch: async (url) => {
			sent.push(`patient ${url.origin}${url.pathname}`);

			return reply(url, {});
		},
	});

	await api.request('GET', '/sandboxes/search', schema);

	await api.request('POST', '/processes', schema, {
		base: 'https://toolbox.example/sbx_1',
		bearer: 'sbx_tok',
		no_idle_timeout: true,
	});

	expect(sent).toEqual([
		'fetch https://api.daytona.com/sandboxes/search',
		'patient https://toolbox.example/sbx_1/processes',
	]);
});

test('a command without a sender never falls back to global fetch', async () => {
	using send = vi
		.spyOn(globalThis, 'fetch')
		.mockResolvedValue(Response.json({}));

	const api = daytona_api({ api_key: 'key' });

	await expect(
		daytona_exec(
			simple_toolbox(api, 'https://toolbox.example/sbx_1'),
			undefined,
			'pwd',
		),
	).rejects.toThrow('fetch_no_idle_timeout');
	expect(send).not.toHaveBeenCalled();
});

test('running a command goes through the sender with no timeout', async () => {
	const sent: string[] = [];

	const api = daytona_api({
		api_key: 'key',
		fetch: async (url) => {
			sent.push(`fetch ${url.pathname}`);

			return reply(url, {});
		},
		patient_fetch: async (url) => {
			sent.push(`patient ${url.pathname}`);

			return new Response(
				JSON.stringify({
					id: 'proc_1',
					state: 'terminal',
					exitCode: 0,
					reason: 'exited',
					logs: { frames: [], nextCursor: '', eof: true },
				}),
				{ status: 201 },
			);
		},
	});

	await daytona_exec(
		simple_toolbox(api, 'https://toolbox.example/sbx_1'),
		undefined,
		'sleep 600',
	);

	expect(sent).toEqual(['patient /sbx_1/processes']);
});

test('errors keep the v2 code and scrub both API key and sandbox access token', async () => {
	const api_key = 'dtn_secret_api_key';
	const token = 'sbx_secret_token';

	const api = daytona_api({
		api_key,
		fetch: async () =>
			Response.json(
				{
					code: 'PROCESS_START_FAILED',
					message: `bad creds ${api_key} and ${token}`,
					source: 'DAYTONA_DAEMON',
				},
				{ status: 400 },
			),
	});

	let caught: unknown;

	try {
		await api.request('GET', '/processes', schema, {
			base: 'https://toolbox.example/sbx_1',
			bearer: token,
		});
	} catch (error) {
		caught = error;
	}

	expect(caught).toBeInstanceOf(DaytonaError);
	expect((caught as DaytonaError).status).toBe(400);
	expect((caught as DaytonaError).code).toBe('PROCESS_START_FAILED');
	expect((caught as DaytonaError).message).not.toContain(api_key);
	expect((caught as DaytonaError).message).not.toContain(token);
});
