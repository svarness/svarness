/**
 * OpenRouter OAuth.
 *
 * OpenRouter exchanges an authorization code for a permanent, user-controlled
 * API key rather than an expiring token pair, so there is nothing to refresh.
 * The callback is a one-shot loopback server on an ephemeral port with a random
 * path, raced against a pasted redirect URL for headless sessions.
 */

import type { OAuthCredential } from '../types.ts';
import { text_of } from '../wire-values.ts';
import {
	start_callback_server,
	wait_for_callback_or_code,
} from './callback-server.ts';
import { LOGIN_CANCELLED } from './device-code.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import { generate_pkce } from './pkce.ts';
import { random_uuid } from './random.ts';
import { error_detail, post_json, to_error } from './request.ts';

const AUTHORIZE_URL = 'https://openrouter.ai/auth';
const KEY_EXCHANGE_URL = 'https://openrouter.ai/api/v1/auth/keys';
const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PATH_PREFIX = '/oauth/callback/';
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const EXCHANGE_TIMEOUT_MS = 30_000;

function parse_authorization_input(
	input: string,
): string | undefined {
	const value = input.trim();

	if (!value) return undefined;

	if (URL.canParse(value))
		return new URL(value).searchParams.get('code') ?? undefined;

	if (value.includes('code='))
		return new URLSearchParams(value).get('code') ?? undefined;

	return value;
}

async function exchange_code(
	code: string,
	verifier: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	if (signal.aborted) throw new Error(LOGIN_CANCELLED);

	const response = await post_json(
		KEY_EXCHANGE_URL,
		{ code, code_verifier: verifier, code_challenge_method: 'S256' },
		{ signal, timeout_ms: EXCHANGE_TIMEOUT_MS },
	).catch((cause: unknown) => {
		if (signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(cause);
	});

	if (!response.ok) {
		const failure_detail = error_detail(response.body);

		throw new Error(
			`OpenRouter key exchange failed (HTTP ${response.status})${failure_detail ? `: ${failure_detail}` : ''}`,
		);
	}

	const key = text_of(response.body?.key);

	if (key === undefined)
		throw new Error(
			'OpenRouter key exchange response carries no key',
		);

	return {
		type: 'oauth',
		access: key,
		refresh: '',
		expires: Number.MAX_SAFE_INTEGER,
	};
}

async function login(
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const { verifier, challenge } = await generate_pkce();

	// OpenRouter sends no `state`; the random path keeps stray requests from
	// completing a sign-in.
	const callback = await start_callback_server({
		provider_name: 'OpenRouter',
		host: CALLBACK_HOST,
		port: 0,
		path: `${CALLBACK_PATH_PREFIX}${random_uuid()}`,
		signal: interaction.signal,
		timeout_ms: LOGIN_TIMEOUT_MS,
		complete: (code) =>
			exchange_code(code, verifier, interaction.signal),
	});

	try {
		const authorize_url = new URL(AUTHORIZE_URL);

		authorize_url.search = new URLSearchParams({
			callback_url: callback.redirect_uri,
			code_challenge: challenge,
			code_challenge_method: 'S256',
		}).toString();

		interaction.notify({
			type: 'progress',
			message: `Listening for the OpenRouter callback on ${callback.redirect_uri}`,
		});
		interaction.notify({
			type: 'auth_url',
			url: authorize_url.toString(),
			instructions:
				'Complete sign-in in your browser. If the browser is on another machine, paste the final redirect URL here.',
		});

		const result = await wait_for_callback_or_code(
			interaction,
			callback,
			{
				message:
					'Complete sign-in in your browser, or paste the authorization code / redirect URL here:',
				placeholder: callback.redirect_uri,
			},
		);

		if (result.type === 'callback') {
			if (result.value === undefined)
				throw new Error('OpenRouter sign-in did not complete');

			return result.value;
		}

		const code = parse_authorization_input(result.input);

		if (!code) throw new Error('Missing authorization code');

		interaction.notify({
			type: 'progress',
			message: 'Exchanging authorization code for an API key...',
		});

		return await exchange_code(code, verifier, interaction.signal);
	} catch (error) {
		if (interaction.signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(error);
	} finally {
		callback.close();
	}
}

export const openrouter_oauth: OAuthFlow = {
	login,

	// The key does not expire, so a refresh hands the stored credential back.
	async refresh(credential) {
		return credential;
	},

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
