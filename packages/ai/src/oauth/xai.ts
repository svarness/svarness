/**
 * xAI (Grok/X subscription) OAuth.
 *
 * RFC 8628 device authorization against auth.x.ai. Refreshed tokens may omit a
 * new refresh token, in which case the stored one stays valid.
 */

import type { OAuthCredential } from '../types.ts';
import {
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import { poll_device_code } from './device-code.ts';
import { token_expiry } from './expiry.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import {
	error_code,
	error_detail,
	post_form,
	require_string,
	to_error,
	type OAuthResponse,
} from './request.ts';
import { trusted_https_url } from './trusted.ts';

/** Public client identifier of the published Grok CLI; not a secret. */
const CLIENT_ID = 'b1a00492-073a-47ea-816f-4c329264a828';

const SCOPE =
	'openid profile email offline_access grok-cli:access api:access';

const DEVICE_CODE_URL = 'https://auth.x.ai/oauth2/device/code';
const TOKEN_URL = 'https://auth.x.ai/oauth2/token';
const DEFAULT_TOKEN_LIFETIME_SECONDS = 3600;

type DeviceCode = {
	device_code: string;
	user_code: string;
	verification_uri: string;
	verification_uri_complete: string | undefined;
	interval_seconds: number | undefined;
	expires_in_seconds: number;
};

function verification_uri<T>(value: T): string {
	// The URI is opened in the browser, so it must be https: no other scheme.
	const trusted = trusted_https_url(value);

	if (!trusted)
		throw new Error('Untrusted verification URI in xAI response');

	return trusted;
}

function parse_device_code(body: WireObject | undefined): DeviceCode {
	const interval = number_of(body?.interval);
	const expires_in = number_of(body?.expires_in);
	const complete = text_of(body?.verification_uri_complete);

	if (expires_in === undefined || expires_in <= 0)
		throw new Error(
			'Invalid xAI device code response field: expires_in',
		);

	return {
		device_code: require_string(
			body,
			'device_code',
			'xAI device code',
		),
		user_code: require_string(body, 'user_code', 'xAI device code'),
		verification_uri: verification_uri(body?.verification_uri),
		verification_uri_complete:
			complete === undefined ? undefined : verification_uri(complete),
		// RFC 8628 allows interval 0; the poller's default applies then.
		interval_seconds:
			interval !== undefined && interval > 0 ? interval : undefined,
		expires_in_seconds: expires_in,
	};
}

function credential_from_token(
	body: WireObject | undefined,
	previous_refresh: string | undefined,
): OAuthCredential {
	const access = require_string(body, 'access_token', 'xAI token');

	const refresh =
		body?.refresh_token === undefined && previous_refresh
			? previous_refresh
			: require_string(body, 'refresh_token', 'xAI token');

	const expires_in = number_of(body?.expires_in);

	if (
		body?.expires_in !== undefined &&
		(expires_in === undefined || expires_in <= 0)
	)
		throw new Error('Invalid xAI token response field: expires_in');

	return {
		type: 'oauth',
		access,
		refresh,
		expires: token_expiry(
			'xai',
			expires_in ?? DEFAULT_TOKEN_LIFETIME_SECONDS,
		),
	};
}

function failure(action: string, response: OAuthResponse): Error {
	const code = error_code(response.body);
	const detail = error_detail(response.body);
	const message = [code, detail].filter(Boolean).join(': ');

	return new Error(
		`xAI OAuth ${action} failed (HTTP ${response.status})${message ? `: ${message}` : ''}`,
	);
}

async function request_device_code(
	client_id: string,
	agent_name: string,
	signal: AbortSignal,
): Promise<DeviceCode> {
	const response = await post_form(
		DEVICE_CODE_URL,
		{
			client_id,
			scope: SCOPE,
			referrer: agent_name,
		},
		{ signal },
	);

	if (!response.ok) throw failure('device authorization', response);

	return parse_device_code(response.body);
}

async function poll_for_tokens(
	client_id: string,
	device: DeviceCode,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	return poll_device_code<OAuthCredential>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: device.expires_in_seconds,
		wait_before_first_poll: true,
		signal,
		poll: async () => {
			const response = await post_form(
				TOKEN_URL,
				{
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
					client_id,
					device_code: device.device_code,
				},
				{ signal },
			);

			if (response.ok) {
				try {
					return {
						status: 'complete',
						value: credential_from_token(response.body, undefined),
					};
				} catch (error) {
					return {
						status: 'failed',
						message: to_error(error).message,
					};
				}
			}

			const code = error_code(response.body);
			const interval = response.body?.interval;

			if (code === 'authorization_pending')
				return { status: 'pending' };

			if (code === 'slow_down')
				return {
					status: 'slow_down',
					interval_seconds: number_of(interval),
				};

			if (code === 'access_denied' || code === 'authorization_denied')
				return {
					status: 'failed',
					message: 'xAI device authorization was denied',
				};

			if (code === 'expired_token')
				return {
					status: 'failed',
					message: 'xAI device code expired',
				};

			return {
				status: 'failed',
				message: failure('device token polling', response).message,
			};
		},
	});
}

async function refresh(
	client_id: string,
	refresh_token: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const response = await post_form(
		TOKEN_URL,
		{
			grant_type: 'refresh_token',
			client_id,
			refresh_token,
		},
		{ signal },
	);

	if (!response.ok) throw failure('token refresh', response);

	return credential_from_token(response.body, refresh_token);
}

async function login(
	client_id: string,
	agent_name: string,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const device = await request_device_code(
		client_id,
		agent_name,
		interaction.signal,
	);

	interaction.notify({
		type: 'device_code',
		userCode: device.user_code,
		verificationUri:
			device.verification_uri_complete ?? device.verification_uri,
		intervalSeconds: device.interval_seconds,
		expiresInSeconds: device.expires_in_seconds,
	});

	return poll_for_tokens(client_id, device, interaction.signal);
}

export const xai_oauth: OAuthFlow = {
	login: (interaction, options) =>
		login(
			options.client_id ?? CLIENT_ID,
			options.agentName ?? 'svarness',
			interaction,
		),
	refresh: (credential, signal) =>
		refresh(
			credential.client_id ?? CLIENT_ID,
			credential.refresh,
			signal,
		),

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
