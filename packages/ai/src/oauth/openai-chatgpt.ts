/**
 * OpenAI sign-in with a ChatGPT subscription.
 *
 * This public-client flow registers a new client for every login (the issued
 * client id comes back in the callback) and sends the resulting user access
 * token straight to api.openai.com. It needs a stable per-installation UUID,
 * because OpenAI identifies the agent host by it.
 */

import type { OAuthCredential } from '../types.ts';
import {
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import { start_callback_server } from './callback-server.ts';
import { LOGIN_CANCELLED } from './device-code.ts';
import type {
	OAuthFlow,
	OAuthFlowInteraction,
	OAuthLoginOptions,
} from './flow.ts';
import { stored_string } from './flow.ts';
import { generate_pkce } from './pkce.ts';
import { UUID_PATTERN, random_token } from './random.ts';
import {
	error_detail,
	post_form,
	require_string,
	to_error,
} from './request.ts';

const AUTHORIZE_URL =
	'https://auth.openai.com/api/accounts/authorize';

const TOKEN_URL = 'https://auth.openai.com/api/accounts/oauth/token';
const RESOURCE = 'https://api.openai.com/v1';

/**
 * Every login registers a client with this id and OpenAI returns the issued
 * client id in the callback. It is not a secret.
 */
const DYNAMIC_CLIENT_ID = 'dynamic_agent_client';
const AGENT_NAME_HINT = 'svarness';

const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';
const REDIRECT_URI = `http://${CALLBACK_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`;

const DIRECT_TOKEN_SCOPE = 'chatgpt.tokens.use.direct';
const SCOPE = `openid profile email offline_access resource.invoke ${DIRECT_TOKEN_SCOPE}`;

const EXPIRY_SKEW_MS = 3 * 60 * 1000;

function agent_host_id(
	get_device_id: (() => string) | undefined,
): string {
	// A random UUID here would break the per-installation identity OpenAI is
	// given, so refuse instead of inventing one.
	if (!get_device_id)
		throw new Error(
			'Sign in with ChatGPT needs a device ID (UUID) for this installation, and this client does not provide one.',
		);

	const device_id = get_device_id();

	if (!UUID_PATTERN.test(device_id))
		throw new Error(
			'Sign in with ChatGPT needs a device ID (UUID) for this installation.',
		);

	return `urn:uuid:${device_id.toLowerCase()}`;
}

/** The code and issued client id a ChatGPT callback carries. */
type CallbackAuthorization = { code: string; client_id: string };

function authorization_from_callback(
	url: URL,
	expected_state: string,
): CallbackAuthorization {
	const code = url.searchParams.get('code');

	if (!code) throw new Error('Missing authorization code');

	const state = url.searchParams.get('state');

	if (!state) throw new Error('Missing OAuth state');

	if (state !== expected_state)
		throw new Error('OAuth state mismatch');

	const client_id = url.searchParams.get('client_id')?.trim();

	if (!client_id)
		throw new Error(
			'OpenAI sign-in callback did not contain an issued client ID',
		);

	return { code, client_id };
}

function authorization_from_manual_input(
	input: string,
	expected_state: string,
	redirect_uri: string,
): CallbackAuthorization {
	if (!URL.canParse(input.trim()))
		throw new Error('Paste the full callback URL from the browser');

	const url = new URL(input.trim());
	const expected = new URL(redirect_uri);

	if (
		url.origin !== expected.origin ||
		url.pathname !== expected.pathname
	)
		throw new Error(
			`The pasted callback URL must start with ${redirect_uri}`,
		);

	const error = url.searchParams.get('error');

	if (error)
		throw new Error(`ChatGPT authorization failed: ${error}`);

	return authorization_from_callback(url, expected_state);
}

async function request_token(
	fields: Record<string, string>,
	signal: AbortSignal,
): Promise<WireObject> {
	const response = await post_form(TOKEN_URL, fields, { signal });

	if (!response.ok) {
		const detail = error_detail(response.body);

		throw new Error(
			`OpenAI token request failed (HTTP ${response.status})${detail ? `: ${detail}` : response.text.trim() ? `: ${response.text.trim()}` : ''}`,
		);
	}

	if (!response.body)
		throw new Error('OpenAI token response must be a JSON object');

	return response.body;
}

function credential_from_token_response(
	body: WireObject,
	client_id: string,
): OAuthCredential {
	const access = require_string(body, 'access_token', 'OpenAI token');

	const refresh = require_string(
		body,
		'refresh_token',
		'OpenAI token',
	);

	const scope = require_string(body, 'scope', 'OpenAI token');
	const expires_in = number_of(body.expires_in);

	if (expires_in === undefined || expires_in <= 0)
		throw new Error(
			'OpenAI token response has an invalid expires_in',
		);

	const scopes = scope.trim().split(/\s+/).filter(Boolean);

	if (!scopes.includes(DIRECT_TOKEN_SCOPE))
		throw new Error(
			`OpenAI sign-in did not grant ${DIRECT_TOKEN_SCOPE}`,
		);

	return {
		type: 'oauth',
		access,
		refresh,
		expires: Date.now() + expires_in * 1000 - EXPIRY_SKEW_MS,
		clientId: client_id,
		scopes,
	};
}

async function exchange_code(
	code: string,
	verifier: string,
	client_id: string,
	redirect_uri: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const body = await request_token(
		{
			grant_type: 'authorization_code',
			client_id,
			code,
			code_verifier: verifier,
			redirect_uri,
			resource: RESOURCE,
		},
		signal,
	);

	// The ID token is not read; its presence is part of the response contract.
	const id_token = text_of(body.id_token)?.trim();

	if (!id_token)
		throw new Error(
			'OpenAI token response did not contain an ID token',
		);

	return credential_from_token_response(body, client_id);
}

async function login(
	interaction: OAuthFlowInteraction,
	options: OAuthLoginOptions,
): Promise<OAuthCredential> {
	const host_id = agent_host_id(options.get_device_id);
	const { verifier, challenge } = await generate_pkce();
	const state = random_token(32);
	const nonce = random_token(32);
	const port = options.callback_port ?? CALLBACK_PORT;
	let redirect_uri = REDIRECT_URI;

	// Without this server the browser callback would reach whatever else holds
	// the port and be rejected there, so fail with a clear message instead.
	const callback = await start_callback_server({
		provider_name: 'ChatGPT',
		host: CALLBACK_HOST,
		port,
		path: CALLBACK_PATH,
		state,
		signal: interaction.signal,
		complete: async (_code, url) => {
			const result = authorization_from_callback(url, state);

			interaction.notify({
				type: 'progress',
				message: 'Exchanging authorization code for tokens...',
			});

			return exchange_code(
				result.code,
				verifier,
				result.client_id,
				redirect_uri,
				interaction.signal,
			);
		},
	}).catch((cause: unknown) => {
		const failure = to_error(cause);

		if (
			failure instanceof Error &&
			'code' in failure &&
			failure.code === 'EADDRINUSE'
		)
			throw new Error(
				`Port ${port} is in use, probably by an unfinished sign-in in another session or by another agent CLI. Cancel that sign-in and try again.`,
			);

		throw failure;
	});

	redirect_uri = callback.redirect_uri;

	const authorization_url = new URL(AUTHORIZE_URL);

	authorization_url.search = new URLSearchParams({
		client_id: DYNAMIC_CLIENT_ID,
		agent_name_hint: options.agentName ?? AGENT_NAME_HINT,
		ext_agent_host_id: host_id,
		response_type: 'code',
		redirect_uri,
		resource: RESOURCE,
		scope: SCOPE,
		state,
		code_challenge: challenge,
		code_challenge_method: 'S256',
		nonce,
	}).toString();

	interaction.notify({
		type: 'auth_url',
		url: authorization_url.toString(),
		instructions:
			'Complete sign-in in your browser. If the callback does not complete, paste the final redirect URL here.',
	});

	const manual_abort = new AbortController();

	const manual = interaction
		.prompt({
			type: 'manual_code',
			message:
				'Complete login in your browser, or paste the final redirect URL here:',
			placeholder: redirect_uri,
			signal: AbortSignal.any([
				manual_abort.signal,
				interaction.signal,
			]),
		})
		.then((input) => {
			const parsed = authorization_from_manual_input(
				input,
				state,
				redirect_uri,
			);

			interaction.notify({
				type: 'progress',
				message: 'Exchanging authorization code for tokens...',
			});

			return exchange_code(
				parsed.code,
				verifier,
				parsed.client_id,
				redirect_uri,
				interaction.signal,
			);
		});

	try {
		const result = await Promise.race([callback.result, manual]);

		if (result === undefined)
			throw new Error('ChatGPT sign-in did not complete');

		return result;
	} catch (error) {
		if (interaction.signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(error);
	} finally {
		manual_abort.abort();
		callback.close();
	}
}

export const openai_chatgpt_oauth: OAuthFlow = {
	login,

	async refresh(credential, signal) {
		const client_id = stored_string(
			credential,
			'clientId',
			'Stored ChatGPT credential has no issued client ID; sign in again.',
		);

		const body = await request_token(
			{
				grant_type: 'refresh_token',
				client_id,
				refresh_token: credential.refresh,
				resource: RESOURCE,
			},
			signal,
		);

		return credential_from_token_response(body, client_id);
	},

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
