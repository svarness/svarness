/**
 * OpenAI Codex (ChatGPT Plus/Pro) OAuth.
 *
 * Two sign-in methods: a browser callback on the port the Codex CLI also uses,
 * and a device-code method for headless machines. The account id the API needs
 * is read from the ChatGPT claim inside the access token.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import {
	start_callback_server,
	wait_for_callback_or_code,
} from './callback-server.ts';
import { LOGIN_CANCELLED, poll_device_code } from './device-code.ts';
import { token_expiry } from './expiry.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import { generate_pkce } from './pkce.ts';
import { base64url_decode, random_hex } from './random.ts';
import {
	error_code,
	post_form,
	post_json,
	to_error,
	type OAuthResponse,
} from './request.ts';
import { trusted_http_url } from './trusted.ts';

/** Public client identifier of OpenAI's published Codex CLI; not a secret. */
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const AUTH_BASE_URL = 'https://auth.openai.com';
const AUTHORIZE_URL = `${AUTH_BASE_URL}/oauth/authorize`;
const TOKEN_URL = `${AUTH_BASE_URL}/oauth/token`;
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';
const REDIRECT_URI = `http://localhost:${CALLBACK_PORT}${CALLBACK_PATH}`;

const DEVICE_USER_CODE_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/usercode`;
const DEVICE_TOKEN_URL = `${AUTH_BASE_URL}/api/accounts/deviceauth/token`;
const DEVICE_VERIFICATION_URI = `${AUTH_BASE_URL}/codex/device`;
const DEVICE_REDIRECT_URI = `${AUTH_BASE_URL}/deviceauth/callback`;
const DEVICE_CODE_TIMEOUT_SECONDS = 15 * 60;

const SCOPE = 'openid profile email offline_access';
const JWT_CLAIM_PATH = 'https://api.openai.com/auth';

const LOGIN_METHOD_BROWSER = 'browser';
const LOGIN_METHOD_DEVICE_CODE = 'device_code';

type Token = { access: string; refresh: string; expires: number };

type AuthorizationInput = { code?: string; state?: string };

/** Accept a bare code, a `code#state` pair, a query string or a full redirect URL. */
export function parse_authorization_input(
	input: string,
): AuthorizationInput {
	const value = input.trim();

	if (!value) return {};

	if (URL.canParse(value)) {
		const url = new URL(value);

		return {
			code: url.searchParams.get('code') ?? undefined,
			state: url.searchParams.get('state') ?? undefined,
		};
	}

	if (value.includes('#')) {
		const [code, state] = value.split('#', 2);

		return { code, state };
	}

	if (value.includes('code=')) {
		const params = new URLSearchParams(value);

		return {
			code: params.get('code') ?? undefined,
			state: params.get('state') ?? undefined,
		};
	}

	return { code: value };
}

function jwt_payload(token: string): WireObject | undefined {
	const parts = token.split('.');

	if (parts.length !== 3) return undefined;

	const decoded = base64url_decode(parts[1] ?? '');

	if (decoded === undefined) return undefined;

	try {
		const parsed: unknown = JSON.parse(decoded);

		return is_object(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

function account_id_from_access_token(
	access: string,
): string | undefined {
	const claim = jwt_payload(access)?.[JWT_CLAIM_PATH];

	if (!is_object(claim)) return undefined;

	return text_of(claim.chatgpt_account_id);
}

async function read_token(
	response: OAuthResponse,
	operation: string,
): Promise<Token> {
	if (!response.ok) {
		const detail = response.text.trim();

		throw new Error(
			`OpenAI Codex token ${operation} failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
		);
	}

	const access = response.body?.access_token;
	const refresh = response.body?.refresh_token;
	const expires_in = number_of(response.body?.expires_in);

	if (
		!is_string(access) ||
		!is_string(refresh) ||
		!is_number(expires_in)
	)
		throw new Error(
			`OpenAI Codex token ${operation} response is missing token fields`,
		);

	return {
		access,
		refresh,
		expires: token_expiry('openai-codex', expires_in),
	};
}

function credential_from_token(token: Token): OAuthCredential {
	const account_id = account_id_from_access_token(token.access);

	if (!account_id)
		throw new Error(
			'Could not read the ChatGPT account id from the access token',
		);

	return {
		type: 'oauth',
		access: token.access,
		refresh: token.refresh,
		expires: token.expires,
		accountId: account_id,
	};
}

async function exchange_code(
	client_id: string,
	code: string,
	verifier: string,
	redirect_uri: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const response = await post_form(
		TOKEN_URL,
		{
			grant_type: 'authorization_code',
			client_id,
			code,
			code_verifier: verifier,
			redirect_uri,
		},
		{ signal },
	);

	return credential_from_token(
		await read_token(response, 'exchange'),
	);
}

async function refresh_token(
	client_id: string,
	refresh: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	let response;

	try {
		response = await post_form(
			TOKEN_URL,
			{
				grant_type: 'refresh_token',
				refresh_token: refresh,
				client_id,
			},
			{ signal },
		);
	} catch (error) {
		throw new Error(
			`OpenAI Codex token refresh failed: ${to_error(error).message}`,
		);
	}

	return credential_from_token(await read_token(response, 'refresh'));
}

type DeviceAuthorization = {
	device_auth_id: string;
	user_code: string;
	interval_seconds: number;
};

async function start_device_authorization(
	client_id: string,
	signal: AbortSignal,
): Promise<DeviceAuthorization> {
	const response = await post_json(
		DEVICE_USER_CODE_URL,
		{ client_id },
		{ signal },
	);

	if (!response.ok) {
		if (response.status === 404)
			throw new Error(
				'OpenAI Codex device code sign-in is not enabled for this server. Use browser login or check the server URL.',
			);

		throw new Error(
			`OpenAI Codex device code request failed (HTTP ${response.status})${response.text.trim() ? `: ${response.text.trim()}` : ''}`,
		);
	}

	const body = response.body;
	const raw_interval = body?.interval;
	const device_auth_id = body?.device_auth_id;
	const user_code = body?.user_code;

	const interval_seconds = is_string(raw_interval)
		? Number(raw_interval.trim())
		: raw_interval;

	const interval = number_of(interval_seconds);

	if (
		!is_string(device_auth_id) ||
		!is_string(user_code) ||
		interval === undefined ||
		interval < 0
	)
		throw new Error('Invalid OpenAI Codex device code response');

	return {
		device_auth_id,
		user_code,
		interval_seconds: interval,
	};
}

async function poll_device_authorization(
	device: DeviceAuthorization,
	signal: AbortSignal,
): Promise<{ authorization_code: string; code_verifier: string }> {
	return poll_device_code<{
		authorization_code: string;
		code_verifier: string;
	}>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: DEVICE_CODE_TIMEOUT_SECONDS,
		signal,
		poll: async () => {
			const response = await post_json(
				DEVICE_TOKEN_URL,
				{
					device_auth_id: device.device_auth_id,
					user_code: device.user_code,
				},
				{ signal },
			);

			if (response.ok) {
				const body = response.body;
				const authorization_code = body?.authorization_code;
				const code_verifier = body?.code_verifier;

				if (
					!is_string(authorization_code) ||
					!is_string(code_verifier)
				)
					return {
						status: 'failed',
						message:
							'Invalid OpenAI Codex device auth token response',
					};

				return {
					status: 'complete',
					value: {
						authorization_code,
						code_verifier,
					},
				};
			}

			if (response.status === 403 || response.status === 404)
				return { status: 'pending' };

			const code = error_code(response.body);

			if (code === 'deviceauth_authorization_pending')
				return { status: 'pending' };

			if (code === 'slow_down') return { status: 'slow_down' };

			return {
				status: 'failed',
				message: `OpenAI Codex device auth failed (HTTP ${response.status})${response.text.trim() ? `: ${response.text.trim()}` : ''}`,
			};
		},
	});
}

function authorization_url(
	client_id: string,
	challenge: string,
	state: string,
	originator: string,
	redirect_uri: string,
): string {
	const url = new URL(AUTHORIZE_URL);

	url.searchParams.set('response_type', 'code');
	url.searchParams.set('client_id', client_id);
	url.searchParams.set('redirect_uri', redirect_uri);
	url.searchParams.set('scope', SCOPE);
	url.searchParams.set('code_challenge', challenge);
	url.searchParams.set('code_challenge_method', 'S256');
	url.searchParams.set('state', state);
	url.searchParams.set('id_token_add_organizations', 'true');
	url.searchParams.set('codex_cli_simplified_flow', 'true');
	url.searchParams.set('originator', originator);

	return url.toString();
}

async function login_device_code(
	client_id: string,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const device = await start_device_authorization(
		client_id,
		interaction.signal,
	);

	const verification_uri =
		trusted_http_url(DEVICE_VERIFICATION_URI) ??
		DEVICE_VERIFICATION_URI;

	interaction.notify({
		type: 'device_code',
		userCode: device.user_code,
		verificationUri: verification_uri,
		intervalSeconds: device.interval_seconds,
		expiresInSeconds: DEVICE_CODE_TIMEOUT_SECONDS,
	});

	const code = await poll_device_authorization(
		device,
		interaction.signal,
	);

	return exchange_code(
		client_id,
		code.authorization_code,
		code.code_verifier,
		DEVICE_REDIRECT_URI,
		interaction.signal,
	);
}

async function login_browser(
	client_id: string,
	interaction: OAuthFlowInteraction,
	originator: string,
	callback_port: number | undefined,
): Promise<OAuthCredential> {
	const { verifier, challenge } = await generate_pkce();
	const state = random_hex(16);

	// Port 1455 is shared with the Codex CLI; when it is taken, login continues
	// with a pasted redirect URL.
	const callback = await start_callback_server({
		provider_name: 'OpenAI',
		host: CALLBACK_HOST,
		// The registered redirect uses localhost while the socket binds 127.0.0.1,
		// so the redirect host stays separate from the bind host.
		redirect_host: 'localhost',
		port: callback_port ?? CALLBACK_PORT,
		path: CALLBACK_PATH,
		state,
		signal: interaction.signal,
		complete: async (code) => code,
	}).catch(() => undefined);

	const redirect_uri = callback?.redirect_uri ?? REDIRECT_URI;

	interaction.notify({
		type: 'auth_url',
		url: authorization_url(
			client_id,
			challenge,
			state,
			originator,
			redirect_uri,
		),
		instructions:
			'A browser window should open. Complete login to finish.',
	});

	try {
		const result = await wait_for_callback_or_code(
			interaction,
			callback,
			{
				message:
					'Complete login in your browser, or paste the authorization code / redirect URL here:',
				placeholder: callback?.redirect_uri ?? REDIRECT_URI,
			},
		);

		let code: string | undefined;

		if (result.type === 'callback') {
			code = result.value;
		} else {
			const parsed = parse_authorization_input(result.input);

			if (parsed.state && parsed.state !== state)
				throw new Error('OAuth state mismatch');

			code = parsed.code;
		}

		if (!code) throw new Error('Missing authorization code');

		return await exchange_code(
			client_id,
			code,
			verifier,
			redirect_uri,
			interaction.signal,
		);
	} catch (error) {
		if (interaction.signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(error);
	} finally {
		callback?.close();
	}
}

export const openai_codex_oauth: OAuthFlow = {
	async login(interaction, options) {
		const client_id = options.client_id ?? CLIENT_ID;

		const method = await interaction.prompt({
			type: 'select',
			message: 'Select OpenAI Codex login method:',
			options: [
				{
					id: LOGIN_METHOD_BROWSER,
					label: 'Browser login (default)',
				},
				{
					id: LOGIN_METHOD_DEVICE_CODE,
					label: 'Device code login (headless)',
				},
			],
		});

		if (method === LOGIN_METHOD_DEVICE_CODE)
			return login_device_code(client_id, interaction);

		if (method !== LOGIN_METHOD_BROWSER)
			throw new Error(`Unknown OpenAI Codex login method: ${method}`);

		return login_browser(
			client_id,
			interaction,
			options.agentName ?? 'svarness',
			options.callback_port,
		);
	},

	refresh: (credential, signal) =>
		refresh_token(
			credential.client_id ?? CLIENT_ID,
			credential.refresh,
			signal,
		),

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
