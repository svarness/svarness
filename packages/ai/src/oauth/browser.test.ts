import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { oauth_login, oauth_refresh } from '../oauth.ts';
import type { JsonObject } from '../types.ts';
import { is_string } from '../wire-values.ts';
import {
	chatgpt_access_token,
	form_body,
	json_body,
	json_response,
	loopback_get,
	make_interaction,
	query_value,
	type Reply,
	text_response,
	transport_for,
} from './fixtures.ts';

/** Ask the flow's own pending callback server for the redirect the browser would make. */
async function complete_callback(
	redirect_uri: string,
	params: Record<string, string>,
): Promise<string> {
	const url = new URL(redirect_uri);

	for (const [key, value] of Object.entries(params))
		url.searchParams.set(key, value);

	const response = await loopback_get(url.href);

	return response.text;
}

const CHATGPT_TOKEN_URL =
	'https://auth.openai.com/api/accounts/oauth/token';

function chatgpt_tokens(overrides: JsonObject = {}) {
	return json_response({
		access_token: 'chatgpt-access',
		refresh_token: 'chatgpt-refresh',
		id_token: 'id-token',
		expires_in: 3600,
		scope:
			'openid profile email offline_access resource.invoke chatgpt.tokens.use.direct',
		...overrides,
	});
}

void test(
	'chatgpt sign-in refuses to invent a device id',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {});

		const session = make_interaction(t);

		await assert.rejects(oauth_login('openai', session.interaction), {
			message:
				/Sign in with ChatGPT needs a device ID \(UUID\) for this installation/,
		});

		assert.equal(session.prompts.length, 0);
		assert.equal(transport.requests.length, 0);
	},
);

void test(
	'chatgpt browser sign-in stores the issued client id and granted scopes',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${CHATGPT_TOKEN_URL}`]: chatgpt_tokens(),
		});

		const session = make_interaction(t);

		const login = oauth_login('openai', session.interaction, {
			agentName: 'svarness',
			callback_port: 0,
			get_device_id: () => '0199A55B-2E35-7000-8000-000000000000',
		});

		const link = await session.wait_for_event('auth_url', login);

		assert.ok(link.type === 'auth_url');

		const url = new URL(link.url);

		assert.equal(
			url.origin + url.pathname,
			'https://auth.openai.com/api/accounts/authorize',
		);
		assert.equal(
			url.searchParams.get('client_id'),
			'dynamic_agent_client',
		);
		assert.equal(url.searchParams.get('agent_name_hint'), 'svarness');
		assert.equal(
			url.searchParams.get('ext_agent_host_id'),
			'urn:uuid:0199a55b-2e35-7000-8000-000000000000',
		);
		assert.equal(
			url.searchParams.get('resource'),
			'https://api.openai.com/v1',
		);
		assert.equal(
			url.searchParams.get('code_challenge_method'),
			'S256',
		);
		assert.ok(url.searchParams.get('nonce'));

		const redirect_uri = url.searchParams.get('redirect_uri');

		assert.ok(redirect_uri);

		await complete_callback(redirect_uri, {
			code: 'chatgpt-code',
			state: query_value(link.url, 'state'),
			client_id: 'issued-client-id',
		});

		const credential = await login;

		assert.equal(credential.access, 'chatgpt-access');
		assert.equal(credential.refresh, 'chatgpt-refresh');
		assert.equal(credential.clientId, 'issued-client-id');
		assert.deepEqual(credential.scopes, [
			'openid',
			'profile',
			'email',
			'offline_access',
			'resource.invoke',
			'chatgpt.tokens.use.direct',
		]);

		const [exchange] = transport.requests;
		const body = form_body(exchange!);

		assert.equal(
			exchange!.headers['content-type'],
			'application/x-www-form-urlencoded',
		);
		assert.equal(body.client_id, 'issued-client-id');
		assert.equal(body.grant_type, 'authorization_code');
		assert.equal(body.redirect_uri, redirect_uri);
		assert.equal(body.resource, 'https://api.openai.com/v1');
	},
);

void test(
	'chatgpt sign-in rejects a grant without the direct token scope',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${CHATGPT_TOKEN_URL}`]: chatgpt_tokens({
				scope: 'openid profile',
			}),
		});

		const session = make_interaction(t, {
			answers: [
				() => {
					const link = session.events.find(
						(event) => event.type === 'auth_url',
					);

					assert.ok(link && link.type === 'auth_url');

					const redirect_uri = query_value(link.url, 'redirect_uri');
					const state = query_value(link.url, 'state');

					return `${redirect_uri}?code=c&state=${state}&client_id=issued`;
				},
			],
		});

		await assert.rejects(
			oauth_login('openai', session.interaction, {
				callback_port: 0,
				get_device_id: () => '0199a55b-2e35-7000-8000-000000000000',
			}),
			{ message: /did not grant chatgpt\.tokens\.use\.direct/ },
		);
	},
);

void test(
	'chatgpt refresh needs the stored client id and keeps it',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${CHATGPT_TOKEN_URL}`]: chatgpt_tokens({
				access_token: 'access-2',
			}),
		});

		await assert.rejects(
			oauth_refresh('openai', {
				type: 'oauth',
				access: 'a',
				refresh: 'r',
				expires: 0,
				scopes: ['openid'],
			}),
			{ message: /has no issued client ID; sign in again/ },
		);

		const credential = await oauth_refresh('openai', {
			type: 'oauth',
			access: 'a',
			refresh: 'refresh-1',
			expires: 0,
			clientId: 'issued-client-id',
			scopes: ['openid'],
		});

		assert.equal(credential.access, 'access-2');
		assert.equal(credential.clientId, 'issued-client-id');
		assert.deepEqual(credential.scopes, [
			'openid',
			'profile',
			'email',
			'offline_access',
			'resource.invoke',
			'chatgpt.tokens.use.direct',
		]);

		const body = form_body(transport.requests[0]!);

		assert.equal(body.client_id, 'issued-client-id');
		assert.equal(body.grant_type, 'refresh_token');
		assert.equal(body.refresh_token, 'refresh-1');
	},
);

const OPENROUTER_KEY_URL = 'https://openrouter.ai/api/v1/auth/keys';

function openrouter_session(t: TestContext, response: Response) {
	const transport = transport_for(t, {
		[`POST ${OPENROUTER_KEY_URL}`]: response,
	});

	const session = make_interaction(t, {
		answers: [
			() => {
				const link = session.events.find(
					(event) => event.type === 'auth_url',
				);

				assert.ok(link && link.type === 'auth_url');

				return `${query_value(link.url, 'callback_url')}?code=or-code`;
			},
		],
	});

	return { transport, session };
}

void test(
	'openrouter pasted redirect exchanges the code for a permanent key',
	{ timeout: 20_000 },
	async (t) => {
		const { transport, session } = openrouter_session(
			t,
			json_response({ key: 'sk-or-1' }),
		);

		const credential = await oauth_login(
			'openrouter',
			session.interaction,
		);

		assert.equal(credential.type, 'oauth');
		assert.equal(credential.access, 'sk-or-1');
		assert.equal(credential.refresh, '');
		assert.equal(credential.expires, Number.MAX_SAFE_INTEGER);

		const [exchange] = transport.requests;

		const exchange_body = json_body(exchange!);

		assert.equal(exchange_body.code, 'or-code');
		assert.ok(
			is_string(exchange_body.code_verifier) &&
				exchange_body.code_verifier.length > 0,
			'pkce verifier present',
		);
		assert.equal(exchange_body.code_challenge_method, 'S256');

		const link = session.events.find(
			(event) => event.type === 'auth_url',
		);

		assert.ok(link && link.type === 'auth_url');
		assert.match(link.url, /^https:\/\/openrouter\.ai\/auth\?/);
		assert.match(
			query_value(link.url, 'callback_url'),
			/^http:\/\/127\.0\.0\.1:\d+\/oauth\/callback\/[0-9a-f-]{36}$/,
		);
		assert.equal(
			query_value(link.url, 'code_challenge_method'),
			'S256',
		);

		// The key does not expire, so a refresh hands the same credential back.
		const refreshed = await oauth_refresh('openrouter', credential);

		assert.deepEqual(refreshed, credential);
	},
);

void test(
	'openrouter sign-in fails when the exchange returns no key',
	{ timeout: 20_000 },
	async (t) => {
		const { session } = openrouter_session(
			t,
			json_response({ error: 'no key here' }),
		);

		await assert.rejects(
			oauth_login('openrouter', session.interaction),
			{
				message: /OpenRouter key exchange response carries no key/,
			},
		);
	},
);

const RADIUS_DISCOVERY_URL = 'https://radius.pi.dev/v1/oauth';
const RADIUS_TOKEN_URL = 'https://radius.pi.dev/v1/oauth/token';

async function start_radius_browser_login(
	t: TestContext,
	routes: Record<string, Reply> = {},
) {
	const transport = transport_for(t, {
		[`GET ${RADIUS_DISCOVERY_URL}`]: json_response({
			authorizationEndpoint: 'https://radius.pi.dev/authorize',
		}),
		...routes,
	});

	const session = make_interaction(t, { answers: ['browser'] });

	const login = oauth_login('radius', session.interaction, {
		callback_port: 0,
	});

	const link = await session.wait_for_event('auth_url', login);

	assert.ok(link.type === 'auth_url');

	return { transport, session, login, link };
}

void test(
	'radius browser sign-in discovers the authorization endpoint and completes on the callback',
	{ timeout: 20_000 },
	async (t) => {
		const { session, login, link } = await start_radius_browser_login(
			t,
			{
				[`POST ${RADIUS_TOKEN_URL}`]: json_response({
					access_token: 'radius-access',
					refresh_token: 'radius-refresh',
					expires_in: 3600,
					scope: 'gateway offline_access',
				}),
			},
		);

		const progress = session.events.find(
			(event) => event.type === 'progress',
		);

		assert.ok(progress && progress.type === 'progress');

		const redirect_uri = progress.message.replace(
			'Listening for the OAuth callback on ',
			'',
		);

		assert.match(link.url, /^https:\/\/radius\.pi\.dev\/authorize\?/);
		assert.equal(query_value(link.url, 'client_id'), 'pi-gateway');
		assert.equal(
			query_value(link.url, 'scope'),
			'gateway offline_access',
		);
		assert.equal(query_value(link.url, 'handoff'), 'url');

		const page = await complete_callback(redirect_uri, {
			code: 'radius-code',
			state: query_value(link.url, 'state'),
		});

		assert.match(page, /Authorization received from Radius/);

		const credential = await login;

		assert.equal(credential.access, 'radius-access');
		assert.equal(credential.refresh, 'radius-refresh');
		assert.equal(credential.scope, 'gateway offline_access');
		// The default gateway is not written to the credential.
		assert.equal(credential.gateway, undefined);
	},
);

void test(
	'radius browser sign-in rejects a callback with the wrong state',
	{ timeout: 20_000 },
	async (t) => {
		const { transport, session, login, link } =
			await start_radius_browser_login(t);

		const page = await complete_callback(
			query_value(link.url, 'redirect_uri'),
			{ code: 'radius-code', state: 'not-the-state' },
		);

		assert.match(page, /State mismatch/);
		// The discovery request is the only one: no code was exchanged.
		assert.equal(transport.requests.length, 1);

		session.cancel();

		await assert.rejects(login, { message: /Login cancelled/ });
	},
);

void test(
	'radius refresh exchanges the stored refresh token at the default gateway',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${RADIUS_TOKEN_URL}`]: json_response({
				access_token: 'radius-access-2',
				refresh_token: 'radius-refresh-2',
				expires_in: 3600,
			}),
		});

		const credential = await oauth_refresh('radius', {
			type: 'oauth',
			access: 'radius-access',
			refresh: 'radius-refresh',
			expires: 0,
		});

		assert.equal(credential.access, 'radius-access-2');
		assert.equal(credential.refresh, 'radius-refresh-2');
		// The default gateway and client id are not written to the credential.
		assert.equal(credential.gateway, undefined);
		assert.equal(credential.client_id, undefined);

		const [request] = transport.requests;

		assert.equal(request!.url, RADIUS_TOKEN_URL);
		assert.deepEqual(form_body(request!), {
			grant_type: 'refresh_token',
			client_id: 'pi-gateway',
			refresh_token: 'radius-refresh',
		});
	},
);

void test(
	'radius refresh surfaces the provider error detail',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${RADIUS_TOKEN_URL}`]: json_response(
				{ error_description: 'refresh token expired' },
				400,
			),
		});

		await assert.rejects(
			oauth_refresh('radius', {
				type: 'oauth',
				access: 'a',
				refresh: 'r',
				expires: 0,
			}),
			{
				message:
					/Radius token request failed \(HTTP 400\): refresh token expired/,
			},
		);
	},
);

const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';

void test(
	'codex browser sign-in reads the account id from the access token',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${CODEX_TOKEN_URL}`]: json_response({
				access_token: chatgpt_access_token('account-1'),
				refresh_token: 'codex-refresh',
				expires_in: 3600,
			}),
		});

		const session = make_interaction(t, { answers: ['browser'] });

		const login = oauth_login('openai-codex', session.interaction, {
			client_id: 'test-client',
			agentName: 'svarness',
			callback_port: 0,
		});

		const link = await session.wait_for_event('auth_url', login);

		assert.ok(link.type === 'auth_url');

		const url = new URL(link.url);

		assert.equal(
			url.origin + url.pathname,
			'https://auth.openai.com/oauth/authorize',
		);
		assert.equal(url.searchParams.get('originator'), 'svarness');
		assert.equal(url.searchParams.get('client_id'), 'test-client');
		assert.equal(
			url.searchParams.get('codex_cli_simplified_flow'),
			'true',
		);
		assert.equal(
			url.searchParams.get('id_token_add_organizations'),
			'true',
		);

		const page = await complete_callback(
			query_value(link.url, 'redirect_uri'),
			{
				code: 'codex-code',
				state: query_value(link.url, 'state'),
			},
		);

		assert.match(page, /Authorization received from OpenAI/);

		const credential = await login;

		assert.equal(credential.accountId, 'account-1');
		assert.equal(credential.refresh, 'codex-refresh');
		assert.equal(credential.client_id, 'test-client');
	},
);

void test(
	'codex browser sign-in rejects a token without the account claim',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${CODEX_TOKEN_URL}`]: json_response({
				access_token: 'not-a-jwt',
				refresh_token: 'codex-refresh',
				expires_in: 3600,
			}),
		});

		const session = make_interaction(t, {
			answers: [
				'browser',
				() => {
					const link = session.events.find(
						(event) => event.type === 'auth_url',
					);

					assert.ok(link && link.type === 'auth_url');

					return `${query_value(link.url, 'redirect_uri')}?code=c&state=${query_value(link.url, 'state')}`;
				},
			],
		});

		await assert.rejects(
			oauth_login('openai-codex', session.interaction, {
				callback_port: 0,
			}),
			{ message: /Could not read the ChatGPT account id/ },
		);
	},
);

void test(
	'codex browser sign-in reports a pasted redirect with the wrong state',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${CODEX_TOKEN_URL}`]: text_response('never called', 500),
		});

		const session = make_interaction(t, {
			answers: [
				'browser',
				() => {
					const link = session.events.find(
						(event) => event.type === 'auth_url',
					);

					assert.ok(link && link.type === 'auth_url');

					return `${query_value(link.url, 'redirect_uri')}?code=c&state=wrong`;
				},
			],
		});

		await assert.rejects(
			oauth_login('openai-codex', session.interaction, {
				callback_port: 0,
			}),
			{ message: /OAuth state mismatch/ },
		);
	},
);
