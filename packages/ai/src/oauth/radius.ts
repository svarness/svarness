/**
 * Radius gateway OAuth.
 *
 * Radius is a gateway provider: its OAuth client endpoints live on the gateway
 * itself and only the interactive authorization endpoint is discovered. Two
 * sign-in methods are offered, a discovered browser authorization endpoint and
 * the gateway's device-code endpoint.
 *
 * Limitation: the default client id is the one registered with the default
 * gateway. An installation with its own gateway registration passes `gateway`
 * and `client_id` at login; they are stored on the credential so later
 * refreshes use the same endpoints.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_number,
	is_string,
	number_of,
	text_of,
} from '../wire-values.ts';
import { start_callback_server } from './callback-server.ts';
import { LOGIN_CANCELLED, poll_device_code } from './device-code.ts';
import type {
	OAuthFlow,
	OAuthFlowInteraction,
	OAuthLoginOptions,
} from './flow.ts';
import { generate_pkce } from './pkce.ts';
import { random_uuid } from './random.ts';
import {
	error_code,
	error_detail,
	get_json,
	post_form,
	to_error,
	type OAuthResponse,
} from './request.ts';
import { trusted_http_url } from './trusted.ts';

const DEFAULT_GATEWAY = 'https://radius.pi.dev';
const DEFAULT_CLIENT_ID = 'pi-gateway';
const SCOPE = 'gateway offline_access';

const DEVICE_CODE_GRANT_TYPE =
	'urn:ietf:params:oauth:grant-type:device_code';

const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1456;
const CALLBACK_PATH = '/oauth/callback';
const EXPIRY_SKEW_MS = 60_000;

const LOGIN_METHOD_BROWSER = 'browser';
const LOGIN_METHOD_DEVICE_CODE = 'device-code';

type GatewayConfig = { gateway: string; client_id: string };

/** `example.com` becomes `https://example.com`, trailing slashes removed. */
export function normalize_gateway(value: string): string {
	const with_scheme = /^https?:\/\//iu.test(value)
		? value
		: `https://${value}`;

	return with_scheme.replace(/\/+$/u, '');
}

function config_from(options: OAuthLoginOptions): GatewayConfig {
	return {
		gateway: normalize_gateway(options.gateway ?? DEFAULT_GATEWAY),
		client_id: options.client_id ?? DEFAULT_CLIENT_ID,
	};
}

function config_from_credential(
	credential: OAuthCredential,
): GatewayConfig {
	const stored_gateway = text_of(credential.gateway);
	const stored_client_id = text_of(credential.client_id);

	return {
		gateway: normalize_gateway(stored_gateway ?? DEFAULT_GATEWAY),
		client_id: stored_client_id ?? DEFAULT_CLIENT_ID,
	};
}

/** An OAuth failure that keeps the error code the device poll decides on. */
class RadiusOAuthFailure extends Error {
	readonly oauth_error: string | undefined;

	constructor(message: string, oauth_error: string | undefined) {
		super(message);
		this.oauth_error = oauth_error;
	}
}

function radius_error(
	message: string,
	response: OAuthResponse,
): Error {
	const code = error_code(response.body);
	const detail = error_detail(response.body);

	return new RadiusOAuthFailure(
		`${message} (HTTP ${response.status})${code ? `: ${code}` : ''}${detail ? `: ${detail}` : ''}`,
		code,
	);
}

function oauth_error_code(cause: unknown): string | undefined {
	return cause instanceof RadiusOAuthFailure
		? cause.oauth_error
		: undefined;
}

async function request_token(
	config: GatewayConfig,
	fields: Record<string, string>,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const response = await post_form(
		new URL('/v1/oauth/token', config.gateway).toString(),
		fields,
		{ signal },
	).catch((cause: unknown) => {
		if (signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(cause);
	});

	if (!response.ok)
		throw radius_error('Radius token request failed', response);

	const body = response.body;
	const access = body?.access_token;
	const refresh = body?.refresh_token;
	const expires_in = body?.expires_in;
	const scope = text_of(body?.scope);

	if (
		!is_string(access) ||
		!is_string(refresh) ||
		!is_number(expires_in)
	)
		throw new Error('Radius token response is missing token fields');

	const credential: OAuthCredential = {
		type: 'oauth',
		access,
		refresh,
		expires: Date.now() + expires_in * 1000 - EXPIRY_SKEW_MS,
	};

	if (scope !== undefined) credential.scope = scope;

	if (config.gateway !== DEFAULT_GATEWAY)
		credential.gateway = config.gateway;

	if (config.client_id !== DEFAULT_CLIENT_ID)
		credential.client_id = config.client_id;

	return credential;
}

async function discover_authorization_endpoint(
	gateway: string,
	signal: AbortSignal,
): Promise<string> {
	const response = await get_json(
		new URL('/v1/oauth', gateway).toString(),
		{
			signal,
		},
	);

	if (!response.ok)
		throw new Error(
			`Could not load the Radius OAuth config from ${gateway} (HTTP ${response.status})${response.text.trim() ? `: ${response.text.trim()}` : ''}`,
		);

	const endpoint = trusted_http_url(
		response.body?.authorizationEndpoint,
	);

	if (!endpoint)
		throw new Error(`Invalid Radius OAuth config from ${gateway}`);

	return endpoint;
}

async function login_browser(
	config: GatewayConfig,
	authorization_endpoint: string,
	interaction: OAuthFlowInteraction,
	callback_port: number | undefined,
): Promise<OAuthCredential> {
	const { verifier, challenge } = await generate_pkce();
	const state = random_uuid();

	let redirect_uri = '';

	const callback = await start_callback_server({
		provider_name: 'Radius',
		host: CALLBACK_HOST,
		port: callback_port ?? CALLBACK_PORT,
		path: CALLBACK_PATH,
		state,
		signal: interaction.signal,
		complete: (code) =>
			request_token(
				config,
				{
					grant_type: 'authorization_code',
					client_id: config.client_id,
					redirect_uri,
					code,
					code_verifier: verifier,
				},
				interaction.signal,
			),
	});

	redirect_uri = callback.redirect_uri;

	const authorize_url = new URL(authorization_endpoint);

	authorize_url.search = new URLSearchParams({
		response_type: 'code',
		client_id: config.client_id,
		redirect_uri,
		scope: SCOPE,
		code_challenge: challenge,
		code_challenge_method: 'S256',
		handoff: 'url',
		state,
	}).toString();

	interaction.notify({
		type: 'progress',
		message: `Listening for the OAuth callback on ${redirect_uri}`,
	});
	interaction.notify({
		type: 'auth_url',
		url: authorize_url.toString(),
		instructions: 'Continue in your browser.',
	});

	try {
		const credential = await callback.result;

		if (!credential)
			throw new Error('OAuth callback did not complete.');

		return credential;
	} catch (error) {
		if (interaction.signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(error);
	} finally {
		callback.close();
	}
}

async function request_device_authorization(
	config: GatewayConfig,
	signal: AbortSignal,
) {
	const response = await post_form(
		new URL('/v1/oauth/device', config.gateway).toString(),
		{ client_id: config.client_id, scope: SCOPE },
		{ signal },
	).catch((cause: unknown) => {
		if (signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(cause);
	});

	if (!response.ok)
		throw radius_error(
			'Radius device authorization failed',
			response,
		);

	const body = response.body;
	const verification_uri = trusted_http_url(body?.verification_uri);
	const device_code = text_of(body?.device_code);
	const user_code = text_of(body?.user_code);
	const expires_in = number_of(body?.expires_in);

	if (
		device_code === undefined ||
		user_code === undefined ||
		!verification_uri ||
		expires_in === undefined
	)
		throw new Error(
			'Radius device authorization response is missing required fields',
		);

	return {
		device_code,
		user_code,
		verification_uri,
		expires_in_seconds: expires_in,
		interval_seconds: number_of(body?.interval),
	};
}

async function login_device_code(
	config: GatewayConfig,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const device = await request_device_authorization(
		config,
		interaction.signal,
	);

	interaction.notify({
		type: 'device_code',
		userCode: device.user_code,
		verificationUri: device.verification_uri,
		intervalSeconds: device.interval_seconds,
		expiresInSeconds: device.expires_in_seconds,
	});

	return poll_device_code<OAuthCredential>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: device.expires_in_seconds,
		signal: interaction.signal,
		poll: async () => {
			try {
				const credential = await request_token(
					config,
					{
						grant_type: DEVICE_CODE_GRANT_TYPE,
						client_id: config.client_id,
						device_code: device.device_code,
					},
					interaction.signal,
				);

				return { status: 'complete', value: credential };
			} catch (cause) {
				const code = oauth_error_code(cause);

				if (!code) throw cause;

				switch (code) {
					case 'authorization_pending':
						return { status: 'pending' };
					case 'slow_down':
						return { status: 'slow_down' };
					case 'expired_token':
						return {
							status: 'failed',
							message: 'Device authorization expired.',
						};
					case 'access_denied':
						return {
							status: 'failed',
							message: 'Device authorization was denied.',
						};
					default:
						throw cause;
				}
			}
		},
	});
}

export const radius_oauth: OAuthFlow = {
	async login(interaction, options) {
		const config = config_from(options);

		const method = await interaction.prompt({
			type: 'select',
			message: 'Sign in to Radius:',
			options: [
				{
					id: LOGIN_METHOD_BROWSER,
					label: 'Sign in with browser (recommended)',
				},
				{
					id: LOGIN_METHOD_DEVICE_CODE,
					label: 'Sign in with device code (from another device)',
				},
			],
		});

		if (method === LOGIN_METHOD_DEVICE_CODE)
			return login_device_code(config, interaction);

		if (method !== LOGIN_METHOD_BROWSER)
			throw new Error(`Unknown Radius sign-in method: ${method}`);

		const endpoint = await discover_authorization_endpoint(
			config.gateway,
			interaction.signal,
		);

		return login_browser(
			config,
			endpoint,
			interaction,
			options.callback_port,
		);
	},

	refresh(credential, signal) {
		const config = config_from_credential(credential);

		return request_token(
			config,
			{
				grant_type: 'refresh_token',
				client_id: config.client_id,
				refresh_token: credential.refresh,
			},
			signal,
		);
	},

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
