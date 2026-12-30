import assert from 'node:assert/strict';
import { test } from 'node:test';
import { default_auth_flows } from '../auth.ts';
import { Models, InMemoryCredentialStore } from '../index.ts';
import { oauth_login, oauth_refresh } from '../oauth.ts';
import {
	chatgpt_access_token,
	form_body,
	json_response,
	make_interaction,
	text_response,
	transport_for,
} from './fixtures.ts';

const CODEX_USER_CODE_URL =
	'https://auth.openai.com/api/accounts/deviceauth/usercode';

const CODEX_DEVICE_TOKEN_URL =
	'https://auth.openai.com/api/accounts/deviceauth/token';

const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';

void test(
	'codex device-code sign-in polls until the authorization code arrives',
	{ timeout: 20_000 },
	async (t) => {
		let polls = 0;

		const transport = transport_for(t, {
			[`POST ${CODEX_USER_CODE_URL}`]: json_response({
				device_auth_id: 'device-auth-1',
				user_code: 'ABCD-1234',
				interval: 1,
			}),
			[`POST ${CODEX_DEVICE_TOKEN_URL}`]: () => {
				polls += 1;

				return polls === 1
					? text_response('pending', 403)
					: json_response({
							authorization_code: 'device-code',
							code_verifier: 'device-verifier',
						});
			},
			[`POST ${CODEX_TOKEN_URL}`]: json_response({
				access_token: chatgpt_access_token('account-device'),
				refresh_token: 'refresh-device',
				expires_in: 3600,
			}),
		});

		const session = make_interaction(t, { answers: ['device_code'] });

		const credential = await oauth_login(
			'openai-codex',
			session.interaction,
		);

		assert.equal(credential.accountId, 'account-device');
		assert.equal(credential.refresh, 'refresh-device');
		assert.equal(polls, 2);

		const device = session.events.find(
			(event) => event.type === 'device_code',
		);

		assert.ok(device && device.type === 'device_code');
		assert.equal(device.userCode, 'ABCD-1234');
		assert.equal(
			device.verificationUri,
			'https://auth.openai.com/codex/device',
		);

		const exchange = form_body(transport.requests.at(-1)!);

		assert.equal(exchange.code, 'device-code');
		assert.equal(exchange.code_verifier, 'device-verifier');
		assert.equal(
			exchange.redirect_uri,
			'https://auth.openai.com/deviceauth/callback',
		);
	},
);

void test(
	'copilot device sign-in stores the account models and the proxy endpoint',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			'POST https://github.com/login/device/code': json_response({
				device_code: 'gh-device',
				user_code: 'GH-CODE',
				verification_uri: 'https://github.com/login/device',
				interval: 1,
				expires_in: 900,
			}),
			'POST https://github.com/login/oauth/access_token':
				json_response({
					access_token: 'github-token',
				}),
			'GET https://api.github.com/copilot_internal/v2/token':
				json_response({
					token:
						'tid=1;exp=9999999999;proxy-ep=proxy.individual.githubcopilot.com;',
					expires_at: 1_999_999_999,
				}),
			'GET https://api.individual.githubcopilot.com/models':
				json_response({
					data: [
						{
							id: 'gpt-5',
							capabilities: { type: 'chat' },
							model_picker_enabled: true,
							policy: { state: 'enabled' },
						},
						{
							id: 'decision-1',
							capabilities: { type: 'decisions' },
							policy: { state: 'enabled' },
						},
						{
							id: 'no-tools',
							capabilities: {
								type: 'chat',
								supports: { tool_calls: false },
							},
							model_picker_enabled: true,
							policy: { state: 'enabled' },
						},
						{
							id: 'needs-policy',
							capabilities: { type: 'chat' },
							model_picker_enabled: true,
							policy: { state: 'unconfigured' },
						},
						{
							// Not picker-enabled, so its policy is never touched.
							id: 'unconfigured-hidden',
							capabilities: { type: 'chat' },
							policy: { state: 'unconfigured' },
						},
						{
							id: 'disabled',
							capabilities: { type: 'chat' },
							model_picker_enabled: true,
							policy: { state: 'disabled' },
						},
					],
				}),
			'POST https://api.individual.githubcopilot.com/models/needs-policy/policy':
				json_response({ state: 'enabled' }),
		});

		const session = make_interaction(t, { answers: [''] });

		const credential = await oauth_login(
			'github-copilot',
			session.interaction,
		);

		assert.equal(
			credential.access,
			'tid=1;exp=9999999999;proxy-ep=proxy.individual.githubcopilot.com;',
		);
		assert.equal(credential.refresh, 'github-token');
		assert.equal(credential.enterpriseUrl, undefined);
		assert.deepEqual(credential.availableModelIds, [
			'gpt-5',
			'needs-policy',
		]);
		assert.deepEqual(credential.availableClassifierModelIds, [
			'decision-1',
		]);
		assert.equal(
			credential.expires,
			1_999_999_999_000 - 5 * 60 * 1000,
		);

		const device = session.events.find(
			(event) => event.type === 'device_code',
		);

		assert.ok(device && device.type === 'device_code');
		assert.equal(device.userCode, 'GH-CODE');
		assert.equal(
			device.verificationUri,
			'https://github.com/login/device',
		);

		const progress = session.events.find(
			(event) => event.type === 'progress',
		);

		assert.ok(progress && progress.type === 'progress');
		assert.equal(progress.message, 'Enabling models...');

		const policy = transport.requests.find((request) =>
			request.url.endsWith('/models/needs-policy/policy'),
		);

		assert.ok(policy);
		assert.deepEqual(JSON.parse(policy.body), { state: 'enabled' });
		assert.equal(
			policy.headers['copilot-integration-id'],
			'vscode-chat',
		);
		assert.equal(
			transport.requests.some((request) =>
				request.url.endsWith('/unconfigured-hidden/policy'),
			),
			false,
		);
	},
);

void test(
	'copilot rejects an enterprise value that is not a domain',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {});

		const session = make_interaction(t, {
			answers: ['not a domain: at all'],
		});

		await assert.rejects(
			oauth_login('github-copilot', session.interaction),
			{
				message: /Invalid GitHub Enterprise URL\/domain/,
			},
		);

		assert.equal(transport.requests.length, 0);
	},
);

void test(
	'copilot refresh keeps the enterprise host and refreshes the model list',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			'GET https://api.company.ghe.com/copilot_internal/v2/token':
				json_response({
					token: 'copilot-token',
					expires_at: 1_999_999_999,
				}),
			'GET https://copilot-api.company.ghe.com/models': json_response(
				{
					data: [
						{
							id: 'gpt-5',
							capabilities: { type: 'chat' },
							model_picker_enabled: true,
							policy: { state: 'enabled' },
						},
					],
				},
			),
		});

		const credential = await oauth_refresh('github-copilot', {
			type: 'oauth',
			access: 'old-copilot-token',
			refresh: 'github-token',
			expires: 0,
			enterpriseUrl: 'company.ghe.com',
		});

		assert.equal(credential.access, 'copilot-token');
		assert.equal(credential.refresh, 'github-token');
		assert.equal(credential.enterpriseUrl, 'company.ghe.com');
		assert.deepEqual(credential.availableModelIds, ['gpt-5']);
		assert.deepEqual(credential.availableClassifierModelIds, []);
		assert.equal(
			transport.requests[0]!.headers.authorization,
			'Bearer github-token',
		);
		assert.equal(
			transport.requests[1]!.headers.authorization,
			'Bearer copilot-token',
		);
	},
);

const KIMI_DEVICE_URL =
	'https://auth.kimi.com/api/oauth/device_authorization';

const KIMI_TOKEN_URL = 'https://auth.kimi.com/api/oauth/token';

void test(
	'kimi device sign-in polls past authorization_pending',
	{ timeout: 20_000 },
	async (t) => {
		let polls = 0;

		const transport = transport_for(t, {
			[`POST ${KIMI_DEVICE_URL}`]: json_response({
				device_code: 'kimi-device',
				user_code: 'KIMI-CODE',
				verification_uri: 'https://kimi.com/device',
				verification_uri_complete:
					'https://kimi.com/device?code=KIMI-CODE',
				interval: 1,
				expires_in: 900,
			}),
			[`POST ${KIMI_TOKEN_URL}`]: () => {
				polls += 1;

				return polls === 1
					? json_response({ error: 'authorization_pending' }, 400)
					: json_response({
							access_token: 'kimi-access',
							refresh_token: 'kimi-refresh',
							expires_in: 3600,
						});
			},
		});

		const session = make_interaction(t);

		const credential = await oauth_login(
			'kimi-coding',
			session.interaction,
		);

		assert.equal(credential.access, 'kimi-access');
		assert.equal(credential.refresh, 'kimi-refresh');
		assert.equal(polls, 2);

		const device = session.events.find(
			(event) => event.type === 'device_code',
		);

		assert.ok(device && device.type === 'device_code');
		// The complete verification URI is offered so the code is pre-filled.
		assert.equal(
			device.verificationUri,
			'https://kimi.com/device?code=KIMI-CODE',
		);

		const poll_body = form_body(transport.requests.at(-1)!);

		assert.equal(
			poll_body.grant_type,
			'urn:ietf:params:oauth:grant-type:device_code',
		);
		assert.equal(poll_body.device_code, 'kimi-device');
	},
);

void test(
	'kimi refresh retries a server error and then succeeds',
	{ timeout: 20_000 },
	async (t) => {
		let attempts = 0;

		const transport = transport_for(t, {
			[`POST ${KIMI_TOKEN_URL}`]: () => {
				attempts += 1;

				return attempts === 1
					? text_response('upstream error', 503)
					: json_response({
							access_token: 'kimi-access-2',
							refresh_token: 'kimi-refresh-2',
							expires_in: 3600,
						});
			},
		});

		const credential = await oauth_refresh('kimi-coding', {
			type: 'oauth',
			access: 'kimi-access',
			refresh: 'kimi-refresh',
			expires: 0,
		});

		assert.equal(credential.access, 'kimi-access-2');
		assert.equal(attempts, 2);
		assert.equal(
			form_body(transport.requests[0]!).grant_type,
			'refresh_token',
		);
	},
);

void test(
	'kimi refresh reports a dead credential as unauthorized',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${KIMI_TOKEN_URL}`]: json_response(
				{
					error: 'invalid_grant',
					error_description: 'token revoked',
				},
				401,
			),
		});

		await assert.rejects(
			oauth_refresh('kimi-coding', {
				type: 'oauth',
				access: 'a',
				refresh: 'r',
				expires: 0,
			}),
			{
				message:
					/unauthorized \(HTTP 401\): token revoked\. Sign in again\./,
			},
		);
	},
);

const META_DEVICE_URL =
	'https://auth.meta.com/oidc/device/authorization/';

const META_TOKEN_URL = 'https://auth.meta.com/oidc/device/token/';
const META_MINT_URL = 'https://api.meta.ai/muse-code/key';

void test(
	'meta device sign-in exchanges the identity token for a model API key',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${META_DEVICE_URL}`]: json_response({
				device_code: 'meta-device',
				user_code: 'META-CODE',
				verification_uri_complete:
					'https://meta.com/device?code=META-CODE',
				interval: 1,
				expires_in: 900,
			}),
			[`POST ${META_TOKEN_URL}`]: json_response({
				access_token: 'identity-token',
			}),
			[`POST ${META_MINT_URL}`]: json_response({
				api_key: 'minted-key',
			}),
		});

		const session = make_interaction(t);
		const credential = await oauth_login('meta', session.interaction);

		// The identity token is kept as `refresh` so the schedule re-mints the key.
		assert.equal(credential.refresh, 'identity-token');
		assert.equal(credential.access, 'minted-key');

		const remaining = credential.expires - Date.now();

		assert.ok(
			remaining > 23.9 * 60 * 60 * 1000 &&
				remaining <= 24 * 60 * 60 * 1000,
		);

		const mint = transport.requests.at(-1)!;

		assert.equal(mint.headers.authorization, 'Bearer identity-token');
		assert.equal(mint.headers['x-api-version'], '1.0.0');
	},
);

void test(
	'meta re-mints the key on refresh and reports a dead identity token',
	{ timeout: 20_000 },
	async (t) => {
		let minted = 0;

		transport_for(t, {
			[`POST ${META_MINT_URL}`]: () => {
				minted += 1;

				return minted === 1
					? json_response({ api_key: 'minted-key-2' })
					: json_response(
							{ error_description: 'identity token expired' },
							403,
						);
			},
		});

		const credential = await oauth_refresh('meta', {
			type: 'oauth',
			access: 'minted-key',
			refresh: 'identity-token',
			expires: 0,
		});

		assert.equal(credential.access, 'minted-key-2');
		assert.equal(credential.refresh, 'identity-token');

		await assert.rejects(
			oauth_refresh('meta', {
				type: 'oauth',
				access: 'minted-key-2',
				refresh: 'identity-token',
				expires: 0,
			}),
			{
				message:
					/Meta session expired \(HTTP 403\): identity token expired\. Sign in to Meta again\./,
			},
		);
	},
);

const RADIUS_DEVICE_URL = 'https://radius.pi.dev/v1/oauth/device';
const RADIUS_TOKEN_URL = 'https://radius.pi.dev/v1/oauth/token';

void test(
	'radius device sign-in treats authorization_pending as a pending poll',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${RADIUS_DEVICE_URL}`]: json_response({
				device_code: 'radius-device',
				user_code: 'RADIUS-CODE',
				verification_uri: 'https://radius.pi.dev/device',
				interval: 1,
				expires_in: 900,
			}),
			[`POST ${RADIUS_TOKEN_URL}`]: () => {
				const token_requests = transport.requests.filter((request) =>
					request.url.endsWith('/v1/oauth/token'),
				);

				return token_requests.length === 1
					? json_response({ error: 'authorization_pending' }, 400)
					: json_response({
							access_token: 'radius-access',
							refresh_token: 'radius-refresh',
							expires_in: 3600,
						});
			},
		});

		const session = make_interaction(t, { answers: ['device-code'] });

		const credential = await oauth_login(
			'radius',
			session.interaction,
		);

		assert.equal(credential.access, 'radius-access');
		assert.equal(credential.refresh, 'radius-refresh');

		const device = session.events.find(
			(event) => event.type === 'device_code',
		);

		assert.ok(device && device.type === 'device_code');
		assert.equal(device.userCode, 'RADIUS-CODE');
		assert.equal(
			device.verificationUri,
			'https://radius.pi.dev/device',
		);
	},
);

void test(
	'radius refresh uses the stored gateway and client id',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			'POST https://radius.example.com/v1/oauth/token': json_response(
				{
					access_token: 'radius-access-2',
					refresh_token: 'radius-refresh-2',
					expires_in: 60,
					scope: 'gateway offline_access',
				},
			),
		});

		const credential = await oauth_refresh('radius', {
			type: 'oauth',
			access: 'radius-access',
			refresh: 'radius-refresh',
			expires: 0,
			gateway: 'radius.example.com',
			client_id: 'our-client',
		});

		assert.equal(credential.access, 'radius-access-2');
		assert.equal(credential.gateway, 'https://radius.example.com');
		assert.equal(credential.client_id, 'our-client');

		const body = form_body(transport.requests[0]!);

		assert.equal(body.client_id, 'our-client');
		assert.equal(body.grant_type, 'refresh_token');
		// Expiry keeps a one minute margin so a request never starts on a dying token.
		assert.ok(credential.expires - Date.now() < 60_000);
	},
);

const XAI_DEVICE_URL = 'https://auth.x.ai/oauth2/device/code';
const XAI_TOKEN_URL = 'https://auth.x.ai/oauth2/token';

void test(
	'xai device sign-in stores the refreshed token pair',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${XAI_DEVICE_URL}`]: json_response({
				device_code: 'xai-device',
				user_code: 'XAI-CODE',
				verification_uri: 'https://x.ai/device',
				verification_uri_complete:
					'https://x.ai/device?user_code=XAI-CODE',
				interval: 1,
				expires_in: 900,
			}),
			[`POST ${XAI_TOKEN_URL}`]: json_response({
				access_token: 'xai-access',
				refresh_token: 'xai-refresh',
				expires_in: 3600,
			}),
		});

		const session = make_interaction(t);
		const credentials = new InMemoryCredentialStore();

		const models = new Models({
			credentials,
			oauth_clients: new Map([['xai', 'test-client']]),
		});

		await models.login('xai', 'oauth', session.interaction, {
			agentName: 'test-app',
		});
		const credential = await credentials.read('xai');
		assert.ok(credential?.type === 'oauth');

		assert.equal(credential.access, 'xai-access');
		assert.equal(credential.refresh, 'xai-refresh');

		const remaining = credential.expires - Date.now();

		assert.ok(
			remaining > 3600_000 - 320_000 &&
				remaining <= 3600_000 - 295_000,
		);

		const device = session.events.find(
			(event) => event.type === 'device_code',
		);

		assert.ok(device && device.type === 'device_code');
		assert.equal(
			device.verificationUri,
			'https://x.ai/device?user_code=XAI-CODE',
		);

		const device_request = form_body(transport.requests[0]!);

		assert.equal(device_request.referrer, 'test-app');
		assert.equal(device_request.client_id, 'test-client');
		assert.equal(credential.client_id, 'test-client');
		assert.equal(
			device_request.scope,
			'openid profile email offline_access grok-cli:access api:access',
		);
	},
);

void test(
	'xai refuses a verification uri that is not https',
	{ timeout: 20_000 },
	async (t) => {
		const transport = transport_for(t, {
			[`POST ${XAI_DEVICE_URL}`]: json_response({
				device_code: 'xai-device',
				user_code: 'XAI-CODE',
				verification_uri: 'http://x.ai/device',
				expires_in: 900,
			}),
		});

		await assert.rejects(
			oauth_login('xai', make_interaction(t).interaction),
			{
				message: /Untrusted verification URI/,
			},
		);

		const request = form_body(transport.requests[0]!);
		assert.ok(request.client_id);
		assert.equal(request.referrer, 'svarness');
	},
);

void test('a saved client ID wins over the default used for legacy credentials', async (t) => {
	const transport = transport_for(t, {
		[`POST ${XAI_TOKEN_URL}`]: () =>
			json_response({ access_token: 'new' }),
	});

	const flows = await default_auth_flows(
		new Map([['xai', 'app-client']]),
	);

	for (const client_id of [undefined, 'saved-client']) {
		const updated = await flows.refresh(
			'xai',
			{
				type: 'oauth',
				access: 'expired',
				refresh: 'refresh',
				expires: 0,
				client_id,
			},
			new AbortController().signal,
		);

		assert.equal(updated.client_id, client_id ?? 'app-client');
	}

	assert.deepEqual(
		transport.requests.map((request) => form_body(request).client_id),
		['app-client', 'saved-client'],
	);
});

void test(
	'xai refresh keeps the stored refresh token when the response omits one',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${XAI_TOKEN_URL}`]: json_response({
				access_token: 'xai-access-2',
			}),
		});

		const credential = await oauth_refresh('xai', {
			type: 'oauth',
			access: 'xai-access',
			refresh: 'xai-refresh',
			expires: 0,
		});

		assert.equal(credential.access, 'xai-access-2');
		assert.equal(credential.refresh, 'xai-refresh');
		// A response without expires_in falls back to the one hour default.
		const remaining = credential.expires - Date.now();

		assert.ok(remaining > 3600_000 - 320_000);
	},
);

void test(
	'xai refresh failure keeps the provider code and description',
	{ timeout: 20_000 },
	async (t) => {
		transport_for(t, {
			[`POST ${XAI_TOKEN_URL}`]: json_response(
				{
					error: 'invalid_grant',
					error_description: 'refresh token revoked',
				},
				400,
			),
		});

		await assert.rejects(
			oauth_refresh('xai', {
				type: 'oauth',
				access: 'a',
				refresh: 'r',
				expires: 0,
			}),
			{
				message:
					/xAI OAuth token refresh failed \(HTTP 400\): invalid_grant: refresh token revoked/,
			},
		);
	},
);
