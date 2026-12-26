/**
 * Anthropic (Claude Pro/Max) OAuth.
 *
 * Two sign-in methods: a loopback callback on a fixed port, and a copy-code
 * method for headless machines where the browser redirects to a hosted page and
 * the user pastes what Anthropic shows.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_number,
	is_string,
	type WireObject,
} from '../wire-values.ts';
import {
	start_callback_server,
	wait_for_callback_or_code,
} from './callback-server.ts';
import { LOGIN_CANCELLED } from './device-code.ts';
import type {
	OAuthFlow,
	OAuthFlowInteraction,
	OAuthLoginOptions,
} from './flow.ts';
import { generate_pkce } from './pkce.ts';
import { error_detail, post_json, to_error } from './request.ts';

const AUTHORIZE_URL = 'https://claude.ai/oauth/authorize';
const TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';

/**
 * Public client identifier of Anthropic's published Claude Code client. It is
 * not a secret: PKCE protects the exchange and Anthropic accepts any loopback
 * redirect port for it. A registration of our own would be required to change
 * it, so it is not configurable here.
 */
const CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';

const SCOPES =
	'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload';

const CALLBACK_HOST = '127.0.0.1';

/** Preferred so the port can be forwarded into a container or over SSH. */
const CALLBACK_PORT = 53692;
const CALLBACK_PATH = '/callback';
const REDIRECT_HOST = 'localhost';
const DEFAULT_REDIRECT_URI = `http://${REDIRECT_HOST}:${CALLBACK_PORT}${CALLBACK_PATH}`;

const COPY_CODE_REDIRECT_URI =
	'https://platform.claude.com/oauth/code/callback';

const LOGIN_METHOD_BROWSER = 'browser';
const LOGIN_METHOD_COPY_CODE = 'copy_code';

/** Seconds subtracted from every token lifetime so a request never starts on a dying token. */
const EXPIRY_SKEW_MS = 5 * 60 * 1000;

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

/** The credential a token response carries, or a thrown error naming `label`. */
function credential_from_token(
	body: WireObject | undefined,
	label: string,
): OAuthCredential {
	const access = body?.access_token;
	const refresh = body?.refresh_token;
	const expires_in = body?.expires_in;

	if (
		!is_string(access) ||
		!is_string(refresh) ||
		!is_number(expires_in)
	)
		throw new Error(
			`Anthropic token ${label} response is missing token fields`,
		);

	return {
		type: 'oauth',
		access,
		refresh,
		expires: Date.now() + expires_in * 1000 - EXPIRY_SKEW_MS,
	};
}

async function exchange_code(
	code: string,
	state: string,
	verifier: string,
	redirect_uri: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const response = await post_json(
		TOKEN_URL,
		{
			grant_type: 'authorization_code',
			client_id: CLIENT_ID,
			code,
			state,
			redirect_uri,
			code_verifier: verifier,
		},
		{ signal },
	);

	if (!response.ok)
		throw new Error(
			`Anthropic token exchange failed (HTTP ${response.status})${detail_after(response.body, response.text)}`,
		);

	return credential_from_token(response.body, 'exchange');
}

function detail_after(
	body: WireObject | undefined,
	text: string,
): string {
	const detail = error_detail(body);

	if (detail) return `: ${detail}`;

	return text.trim() ? `: ${text.trim()}` : '';
}

function authorize_url(
	redirect_uri: string,
	challenge: string,
	state: string,
): string {
	const params = new URLSearchParams({
		code: 'true',
		client_id: CLIENT_ID,
		response_type: 'code',
		redirect_uri,
		scope: SCOPES,
		code_challenge: challenge,
		code_challenge_method: 'S256',
		state,
	});

	return `${AUTHORIZE_URL}?${params.toString()}`;
}

async function login_browser(
	interaction: OAuthFlowInteraction,
	options: OAuthLoginOptions,
): Promise<OAuthCredential> {
	const { verifier, challenge } = await generate_pkce();
	const preferred_port = options.callback_port ?? CALLBACK_PORT;

	const start = (port: number) =>
		start_callback_server({
			provider_name: 'Anthropic',
			host: CALLBACK_HOST,
			port,
			path: CALLBACK_PATH,
			redirect_host: REDIRECT_HOST,
			state: verifier,
			signal: interaction.signal,
			complete: async (code) => code,
		});

	// Without a callback server the login continues with a pasted redirect URL.
	const callback = await start(preferred_port)
		.catch(() => start(0))
		.catch(() => undefined);

	const redirect_uri = callback?.redirect_uri ?? DEFAULT_REDIRECT_URI;

	try {
		interaction.notify({
			type: 'auth_url',
			url: authorize_url(redirect_uri, challenge, verifier),
			instructions:
				'Complete login in your browser. If the browser is on another machine, paste the final redirect URL here.',
		});

		const result = await wait_for_callback_or_code(
			interaction,
			callback,
			{
				message:
					'Complete login in your browser, or paste the authorization code / redirect URL here:',
				placeholder: redirect_uri,
			},
		);

		let code: string | undefined;
		let state = verifier;

		if (result.type === 'callback') {
			code = result.value;
		} else {
			const parsed = parse_authorization_input(result.input);

			if (parsed.state && parsed.state !== verifier)
				throw new Error('OAuth state mismatch');

			code = parsed.code;
			state = parsed.state ?? verifier;
		}

		if (!code) throw new Error('Missing authorization code');

		interaction.notify({
			type: 'progress',
			message: 'Exchanging authorization code for tokens...',
		});

		return await exchange_code(
			code,
			state,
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

async function login_copy_code(
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const { verifier, challenge } = await generate_pkce();

	interaction.notify({
		type: 'auth_url',
		url: authorize_url(COPY_CODE_REDIRECT_URI, challenge, verifier),
		instructions:
			'Complete login in your browser, then copy the code Anthropic shows and paste it here.',
	});

	const input = await interaction.prompt({
		type: 'manual_code',
		message: 'Paste the code Anthropic shows after you sign in:',
		placeholder: 'code#state',
		signal: interaction.signal,
	});

	const parsed = parse_authorization_input(input);

	if (parsed.state && parsed.state !== verifier)
		throw new Error('OAuth state mismatch');

	if (!parsed.code) throw new Error('Missing authorization code');

	interaction.notify({
		type: 'progress',
		message: 'Exchanging authorization code for tokens...',
	});

	return exchange_code(
		parsed.code,
		parsed.state ?? verifier,
		verifier,
		COPY_CODE_REDIRECT_URI,
		interaction.signal,
	);
}

export const anthropic_oauth: OAuthFlow = {
	async login(interaction, options) {
		const method = await interaction.prompt({
			type: 'select',
			message: 'Select Anthropic login method:',
			options: [
				{
					id: LOGIN_METHOD_BROWSER,
					label: 'Browser login (default)',
				},
				{
					id: LOGIN_METHOD_COPY_CODE,
					label: 'Copy code login (headless)',
				},
			],
		});

		if (method === LOGIN_METHOD_COPY_CODE)
			return login_copy_code(interaction);

		if (method !== LOGIN_METHOD_BROWSER)
			throw new Error(`Unknown Anthropic login method: ${method}`);

		return login_browser(interaction, options);
	},

	async refresh(credential, signal) {
		const response = await post_json(
			TOKEN_URL,
			{
				grant_type: 'refresh_token',
				client_id: CLIENT_ID,
				refresh_token: credential.refresh,
			},
			{ signal },
		);

		if (!response.ok)
			throw new Error(
				`Anthropic token refresh failed (HTTP ${response.status})${detail_after(response.body, response.text)}`,
			);

		return credential_from_token(response.body, 'refresh');
	},

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
