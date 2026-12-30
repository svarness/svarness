import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	start_callback_server,
	wait_for_callback_or_code,
} from './callback-server.ts';
import { LOGIN_CANCELLED } from './device-code.ts';
import { loopback_get, make_interaction } from './fixtures.ts';

async function callback_server(
	context: import('node:test').TestContext,
	options: {
		state?: string;
		complete?: (code: string) => Promise<string>;
		timeout_ms?: number;
		signal?: AbortSignal;
	},
) {
	const server = await start_callback_server<string>({
		provider_name: 'Fixture',
		host: '127.0.0.1',
		port: 0,
		path: '/callback',
		state: options.state,
		timeout_ms: options.timeout_ms,
		signal: options.signal,
		complete: options.complete ?? (async (code) => code),
	});

	// A failing assertion must not leave the port bound and the process alive.
	context.after(() => server.close());

	return server;
}

void test(
	'the callback server answers the authorization code and completes the wait',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, {});

		assert.match(
			server.redirect_uri,
			/^http:\/\/127\.0\.0\.1:\d+\/callback$/,
		);

		const response = await loopback_get(
			`${server.redirect_uri}?code=abc`,
		);

		assert.equal(response.status, 200);
		assert.match(
			response.text,
			/Authorization received from Fixture/,
		);
		assert.match(response.text, /Return to your app/);
		assert.doesNotMatch(response.text, /Signed in/);
		assert.equal(await server.result, 'abc');

		// A second visit must not complete a second sign-in.
		const again = await loopback_get(
			`${server.redirect_uri}?code=abc`,
		);

		assert.equal(again.status, 409);

		server.close();
	},
);

void test(
	'the callback server rejects a mismatched state without finishing the wait',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, { state: 'expected' });

		const response = await loopback_get(
			`${server.redirect_uri}?code=abc&state=other`,
		);

		assert.equal(response.status, 400);
		assert.match(response.text, /State mismatch/);

		// Still waiting, so a good callback afterwards still completes.
		const good = await loopback_get(
			`${server.redirect_uri}?code=abc&state=expected`,
		);

		assert.equal(good.status, 200);
		assert.equal(await server.result, 'abc');

		server.close();
	},
);

void test(
	'the callback server reports a provider error instead of a code',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, {});

		const response = await loopback_get(
			`${server.redirect_uri}?error=access_denied&error_description=user%20said%20no`,
		);

		assert.equal(response.status, 400);
		assert.match(response.text, /user said no/);
		await assert.rejects(server.result, {
			message: 'Fixture authorization failed: user said no',
		});

		server.close();
	},
);

void test(
	'the callback server answers 404 for another path and for a missing code',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, {});
		const base = new URL(server.redirect_uri);

		const wrong_path = await loopback_get(
			new URL('/other', base).href,
		);

		assert.equal(wrong_path.status, 404);

		const no_code = await loopback_get(base.href);

		assert.equal(no_code.status, 400);
		assert.match(no_code.text, /Missing authorization code/);

		server.cancel();
		assert.equal(await server.result, undefined);
		server.close();
	},
);

void test(
	'closing or aborting the callback server fails the wait with a clear error',
	{ timeout: 20_000 },
	async (t) => {
		const closing = await callback_server(t, {});

		closing.close();
		await assert.rejects(closing.result, {
			message: /OAuth callback server closed/,
		});

		const controller = new AbortController();

		const aborted = await callback_server(t, {
			signal: controller.signal,
		});

		controller.abort();
		await assert.rejects(aborted.result, {
			message: LOGIN_CANCELLED,
		});
		aborted.close();
	},
);

void test(
	'the callback server times out a sign-in nobody finishes',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, { timeout_ms: 20 });

		await assert.rejects(server.result, {
			message: 'Fixture sign-in timed out',
		});
		server.close();
	},
);

void test(
	'a pasted code wins over the pending callback wait',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, {});
		const session = make_interaction(t, { answers: ['pasted-code'] });

		const outcome = await wait_for_callback_or_code(
			session.interaction,
			server,
			{ message: 'paste it' },
		);

		assert.deepEqual(outcome, {
			type: 'manual',
			input: 'pasted-code',
		});
		// The callback wait was cancelled rather than failed.
		assert.equal(await server.result, undefined);

		server.close();
	},
);

void test(
	'a browser callback wins over the pending paste prompt',
	{ timeout: 20_000 },
	async (t) => {
		const server = await callback_server(t, {});
		const session = make_interaction(t);

		const wait = wait_for_callback_or_code(
			session.interaction,
			server,
			{
				message: 'paste it',
			},
		);

		await loopback_get(`${server.redirect_uri}?code=browser-code`);

		assert.deepEqual(await wait, {
			type: 'callback',
			value: 'browser-code',
		});
		// The paste prompt was aborted, which rejects inside the wait only.
		assert.equal(session.prompts.length, 1);
		assert.equal(session.prompts[0]?.type, 'manual_code');

		server.close();
	},
);
