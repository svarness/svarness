/**
 * Kimi Code (subscription) OAuth.
 *
 * RFC 8628 device authorization against auth.kimi.com with JSON responses. The
 * access token is sent as a bearer header, so `authorize` returns headers and
 * no api key.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_string,
	number_of,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import { abortable_sleep, poll_device_code } from './device-code.ts';
import { token_expiry } from './expiry.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import {
	error_code,
	error_detail,
	positive_number,
	post_form,
	to_error,
} from './request.ts';
import { trusted_http_url } from './trusted.ts';

/** Public client identifier of the published Kimi Code CLI; not a secret. */
const CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098';
const OAUTH_HOST = 'https://auth.kimi.com';
const DEVICE_CODE_TIMEOUT_SECONDS = 15 * 60;
const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const REFRESH_MAX_RETRIES = 3;

type DeviceAuthorization = {
	device_code: string;
	user_code: string;
	verification_uri: string;
	verification_uri_complete: string;
	interval_seconds: number;
	expires_in_seconds: number;
};

function token_from_body(
	body: WireObject | undefined,
	operation: string,
): OAuthCredential {
	const access = text_of(body?.access_token);
	const refresh = text_of(body?.refresh_token);
	const expires_in = number_of(body?.expires_in);

	if (
		access === undefined ||
		refresh === undefined ||
		expires_in === undefined ||
		expires_in <= 0
	)
		throw new Error(
			`Kimi Code token ${operation} response is missing token fields`,
		);

	return {
		type: 'oauth',
		access,
		refresh,
		expires: token_expiry('kimi-coding', expires_in),
	};
}

async function start_device_authorization(
	client_id: string,
	signal: AbortSignal,
): Promise<DeviceAuthorization> {
	const response = await post_form(
		`${OAUTH_HOST}/api/oauth/device_authorization`,
		{ client_id },
		{ signal },
	);

	if (!response.ok)
		throw new Error(
			`Kimi Code device authorization failed (HTTP ${response.status})${response.text.trim() ? `: ${response.text.trim()}` : ''}`,
		);

	const body = response.body;
	const verification_uri = trusted_http_url(body?.verification_uri);
	const device_code = body?.device_code;
	const user_code = body?.user_code;

	const verification_uri_complete = trusted_http_url(
		body?.verification_uri_complete,
	);

	if (
		!is_string(device_code) ||
		!is_string(user_code) ||
		!verification_uri ||
		!verification_uri_complete
	)
		throw new Error(
			'Invalid Kimi Code device authorization response',
		);

	return {
		device_code,
		user_code,
		verification_uri,
		verification_uri_complete,
		interval_seconds:
			positive_number(body, 'interval') ??
			DEFAULT_POLL_INTERVAL_SECONDS,
		expires_in_seconds:
			positive_number(body, 'expires_in') ??
			DEVICE_CODE_TIMEOUT_SECONDS,
	};
}

async function poll_token(
	client_id: string,
	device: DeviceAuthorization,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	return poll_device_code<OAuthCredential>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: device.expires_in_seconds,
		wait_before_first_poll: true,
		signal,
		poll: async () => {
			const response = await post_form(
				`${OAUTH_HOST}/api/oauth/token`,
				{
					client_id,
					device_code: device.device_code,
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
				},
				{ signal },
			);

			if (response.status >= 500)
				return {
					status: 'failed',
					message: `Kimi Code device token request failed (HTTP ${response.status})${response.text.trim() ? `: ${response.text.trim()}` : ''}`,
				};

			if (response.ok && is_string(response.body?.access_token)) {
				try {
					return {
						status: 'complete',
						value: token_from_body(response.body, 'poll'),
					};
				} catch (error) {
					return {
						status: 'failed',
						message: to_error(error).message,
					};
				}
			}

			const code = error_code(response.body);

			if (code === 'authorization_pending')
				return { status: 'pending' };

			if (code === 'slow_down')
				return {
					status: 'slow_down',
					interval_seconds: positive_number(
						response.body,
						'interval',
					),
				};

			if (code === 'expired_token')
				return {
					status: 'failed',
					message:
						'Kimi Code device authorization expired. Please restart login.',
				};

			if (code === 'access_denied')
				return {
					status: 'failed',
					message: 'Kimi Code login was denied.',
				};

			const detail = error_detail(response.body);

			return {
				status: 'failed',
				message: `Kimi Code device token request failed (HTTP ${response.status})${code ? `: ${code}` : ''}${detail ? `: ${detail}` : ''}`,
			};
		},
	});
}

function retryable_refresh_status(status: number): boolean {
	return status === 429 || status >= 500;
}

async function refresh(
	client_id: string,
	refresh_token: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	let last_error: Error | undefined;

	for (
		let attempt = 0;
		attempt <= REFRESH_MAX_RETRIES;
		attempt += 1
	) {
		if (attempt > 0)
			await abortable_sleep(1000 * 2 ** (attempt - 1), signal);

		signal.throwIfAborted();

		let response;

		try {
			response = await post_form(
				`${OAUTH_HOST}/api/oauth/token`,
				{
					client_id,
					grant_type: 'refresh_token',
					refresh_token,
				},
				{ signal },
			);
		} catch (error) {
			last_error = to_error(error);
			continue;
		}

		if (response.ok) return token_from_body(response.body, 'refresh');

		const detail = error_detail(response.body);

		if (
			response.status === 401 ||
			response.status === 403 ||
			error_code(response.body) === 'invalid_grant'
		)
			throw new Error(
				`Kimi Code token refresh is unauthorized (HTTP ${response.status})${detail ? `: ${detail}` : ''}. Sign in again.`,
			);

		if (
			retryable_refresh_status(response.status) &&
			attempt < REFRESH_MAX_RETRIES
		) {
			last_error = new Error(
				`Kimi Code token refresh failed (HTTP ${response.status})`,
			);
			continue;
		}

		throw new Error(
			`Kimi Code token refresh failed (HTTP ${response.status})${detail ? `: ${detail}` : ''}`,
		);
	}

	throw last_error ?? new Error('Kimi Code token refresh failed');
}

async function login(
	client_id: string,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	const device = await start_device_authorization(
		client_id,
		interaction.signal,
	);

	interaction.notify({
		type: 'device_code',
		userCode: device.user_code,
		verificationUri: device.verification_uri_complete,
		intervalSeconds: device.interval_seconds,
		expiresInSeconds: device.expires_in_seconds,
	});

	return poll_token(client_id, device, interaction.signal);
}

export const kimi_coding_oauth: OAuthFlow = {
	login: (interaction, options) =>
		login(options.client_id ?? CLIENT_ID, interaction),
	refresh: (credential, signal) =>
		refresh(
			credential.client_id ?? CLIENT_ID,
			credential.refresh,
			signal,
		),

	authorize(credential) {
		return {
			headers: { Authorization: `Bearer ${credential.access}` },
		};
	},
};
