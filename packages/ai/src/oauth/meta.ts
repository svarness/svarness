/**
 * Meta (Muse subscription) OAuth.
 *
 * Device authorization against auth.meta.com yields an identity token, which
 * Meta does not accept for inference. It is exchanged for a Model API key that
 * lives about a day, so the identity token is stored as `refresh` and the
 * minted key as `access`: the normal refresh schedule re-mints the key. The
 * identity token itself cannot be renewed, so a rejected mint means signing in
 * again.
 */

import type { OAuthCredential } from '../types.ts';
import {
	is_string,
	text_of,
	type WireObject,
} from '../wire-values.ts';
import { LOGIN_CANCELLED, poll_device_code } from './device-code.ts';
import type { OAuthFlow, OAuthFlowInteraction } from './flow.ts';
import {
	error_code,
	error_detail,
	positive_number,
	post_form,
	post_json,
	to_error,
} from './request.ts';
import { trusted_http_url } from './trusted.ts';

/** Public client identifier of the published Muse Code CLI; not a secret. */
const CLIENT_ID = '1031625952748946';
const AUTH_HOST = 'https://auth.meta.com';
const DEVICE_AUTHORIZATION_URL = `${AUTH_HOST}/oidc/device/authorization/`;
const DEVICE_TOKEN_URL = `${AUTH_HOST}/oidc/device/token/`;
const API_KEY_MINT_URL = 'https://api.meta.ai/muse-code/key';
const API_KEY_LIFETIME_MS = 24 * 60 * 60 * 1000;

type DeviceAuthorization = {
	device_code: string;
	user_code: string;
	verification_uri: string;
	interval_seconds: number | undefined;
	expires_in_seconds: number | undefined;
};

function error_message(body: WireObject | undefined): string {
	const detail = error_detail(body);

	return detail ? `: ${detail}` : '';
}

async function start_device_authorization(
	client_id: string,
	signal: AbortSignal,
): Promise<DeviceAuthorization> {
	const response = await post_form(
		DEVICE_AUTHORIZATION_URL,
		{ client_id },
		{ signal },
	);

	const body = response.body;

	if (!response.ok)
		throw new Error(
			`Meta device authorization failed (HTTP ${response.status})${error_message(body)}`,
		);

	const verification_uri =
		trusted_http_url(body?.verification_uri_complete) ??
		trusted_http_url(body?.verification_uri);

	const device_code = text_of(body?.device_code);
	const user_code = text_of(body?.user_code);

	if (
		device_code === undefined ||
		user_code === undefined ||
		!verification_uri
	)
		throw new Error('Invalid Meta device authorization response');

	return {
		device_code,
		user_code,
		verification_uri,
		interval_seconds: positive_number(body, 'interval'),
		expires_in_seconds: positive_number(body, 'expires_in'),
	};
}

async function poll_identity_token(
	client_id: string,
	device: DeviceAuthorization,
	signal: AbortSignal,
): Promise<string> {
	return poll_device_code<string>({
		interval_seconds: device.interval_seconds,
		expires_in_seconds: device.expires_in_seconds,
		wait_before_first_poll: true,
		signal,
		poll: async () => {
			const response = await post_form(
				DEVICE_TOKEN_URL,
				{
					grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
					device_code: device.device_code,
					client_id,
				},
				{ signal },
			);

			if (response.ok && is_string(response.body?.access_token))
				return {
					status: 'complete',
					value: response.body.access_token,
				};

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

			if (code === 'access_denied')
				return {
					status: 'failed',
					message: 'Meta login was denied.',
				};

			if (code === 'expired_token')
				return {
					status: 'failed',
					message:
						'Meta device authorization expired. Please restart login.',
				};

			return {
				status: 'failed',
				message: `Meta device token request failed (HTTP ${response.status})${error_message(response.body)}`,
			};
		},
	});
}

/** Exchange an identity token for a Model API key, which lives about a day. */
async function mint_api_key(
	identity_token: string,
	signal: AbortSignal,
): Promise<OAuthCredential> {
	const response = await post_json(
		API_KEY_MINT_URL,
		{},
		{
			signal,
			headers: {
				authorization: `Bearer ${identity_token}`,
				'x-api-version': '1.0.0',
			},
		},
	);

	const body = response.body;

	if (response.status === 401 || response.status === 403)
		throw new Error(
			`Meta session expired (HTTP ${response.status})${error_message(body)}. Sign in to Meta again.`,
		);

	if (!response.ok)
		throw new Error(
			`Meta API key mint failed (HTTP ${response.status})${error_message(body)}`,
		);

	const api_key = text_of(body?.api_key);

	if (api_key === undefined) {
		const action_url = trusted_http_url(body?.action_url);

		throw new Error(
			`Meta did not issue an API key.${action_url ? ` Complete setup at ${action_url}` : ''}`,
		);
	}

	return {
		type: 'oauth',
		refresh: identity_token,
		access: api_key,
		expires: Date.now() + API_KEY_LIFETIME_MS,
	};
}

async function login(
	client_id: string,
	interaction: OAuthFlowInteraction,
): Promise<OAuthCredential> {
	try {
		const device = await start_device_authorization(
			client_id,
			interaction.signal,
		);

		interaction.notify({
			type: 'device_code',
			userCode: device.user_code,
			verificationUri: device.verification_uri,
			intervalSeconds: device.interval_seconds,
			expiresInSeconds: device.expires_in_seconds,
		});

		const identity_token = await poll_identity_token(
			client_id,
			device,
			interaction.signal,
		);

		interaction.notify({
			type: 'progress',
			message: 'Enabling Meta Model API access...',
		});

		return await mint_api_key(identity_token, interaction.signal);
	} catch (error) {
		if (interaction.signal.aborted) throw new Error(LOGIN_CANCELLED);

		throw to_error(error);
	}
}

export const meta_oauth: OAuthFlow = {
	login: (interaction, options) =>
		login(options.client_id ?? CLIENT_ID, interaction),
	refresh: (credential, signal) =>
		mint_api_key(credential.refresh, signal),

	authorize(credential) {
		return { apiKey: credential.access };
	},
};
