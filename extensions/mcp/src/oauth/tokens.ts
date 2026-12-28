import * as v from 'valibot';
import type { McpOAuthSettings } from '../config.ts';
import {
	discover,
	oauth_fetch,
	secure_endpoint,
	type Discovery,
	type OAuthChallenge,
} from './discovery.ts';
import { oauth_tokens } from './state.ts';
import type { McpOAuthServerStore, McpOAuthState } from './store.ts';

type Client = NonNullable<McpOAuthState['clientInformation']>;

export function oauth_client_for(
	settings: McpOAuthSettings,
	stored?: Client,
): Client | undefined {
	if (!settings.clientId) return stored;

	return {
		client_id: settings.clientId,
		client_secret: settings.clientSecret,
	};
}

function authenticate(
	client: Client,
	discovery: Discovery,
	headers: Headers,
	form: URLSearchParams,
) {
	const {
		client_id,
		client_secret,
		token_endpoint_auth_method: method,
	} = client;

	const methods =
		discovery.authorizationServerMetadata
			?.token_endpoint_auth_methods_supported;

	const supported = (name: string) =>
		!methods?.length || methods.includes(name);

	const basic = 'client_secret_basic';
	const post = 'client_secret_post';

	const use =
		method && supported(method)
			? method
			: supported(basic)
				? basic
				: post;

	if (client_secret && use === basic) {
		const credentials = Buffer.from(
			`${client_id}:${client_secret}`,
		).toString('base64');

		headers.set('Authorization', `Basic ${credentials}`);
	} else {
		form.set('client_id', client_id);

		if (client_secret && use === post && supported(post))
			form.set('client_secret', client_secret);
	}
}

class TokenError extends Error {}

export async function exchange(
	client: Client,
	discovery: Discovery,
	grant:
		| {
				grant_type: 'authorization_code';
				code: string;
				code_verifier: string;
				redirect_uri: string;
		  }
		| { grant_type: 'refresh_token'; refresh_token: string },
	scope?: string,
	signal?: AbortSignal,
) {
	const endpoint =
		discovery.authorizationServerMetadata?.token_endpoint ??
		new URL('/token', discovery.authorizationServerUrl);

	const headers = new Headers({ Accept: 'application/json' });
	const body = new URLSearchParams(grant);

	if (discovery.resourceMetadata)
		body.set('resource', discovery.resourceMetadata.resource);
	authenticate(client, discovery, headers, body);

	const response = await oauth_fetch(secure_endpoint(endpoint), {
		method: 'POST',
		headers,
		body,
		signal,
		redirect: 'error',
	});

	const value = await response.json();

	if (typeof value?.error === 'string')
		throw new TokenError(value.error);

	if (!response.ok)
		throw new Error(
			`HTTP ${response.status} exchanging OAuth tokens.`,
		);

	// Some servers return numeric lifetimes as text and null optional fields.
	const tokens = v.parse(oauth_tokens, {
		access_token: value?.access_token,
		token_type: value?.token_type,
		expires_in:
			value?.expires_in == null || value.expires_in === ''
				? undefined
				: Number(value.expires_in),
		scope: value?.scope || scope,
		id_token: value?.id_token || undefined,
		refresh_token:
			value?.refresh_token ||
			(grant.grant_type === 'refresh_token'
				? grant.refresh_token
				: undefined),
	});

	const tokens_expire_at =
		tokens.expires_in === undefined
			? undefined
			: Date.now() + tokens.expires_in * 1000;

	return { tokens, tokensExpireAt: tokens_expire_at };
}

// A rotating refresh token must be read, exchanged and replaced under one
// lock. Once sent, finish the exchange even if the caller stops waiting.
export function refresh_tokens(
	store: McpOAuthServerStore,
	settings: McpOAuthSettings,
	stale: string,
	challenge?: OAuthChallenge,
) {
	return store.with_refresh_lock(async () => {
		const state = store.load();

		if (state?.tokens?.access_token !== stale)
			return state?.tokens?.access_token;
		const { refresh_token, scope } = state.tokens;

		const client = oauth_client_for(
			settings,
			state.clientInformation,
		);

		if (!refresh_token || !client) return;
		const discovery = await discover(state, settings, challenge);

		try {
			const result = await exchange(
				client,
				discovery,
				{ grant_type: 'refresh_token', refresh_token },
				scope,
			);

			if (!settings.authServerMetadataUrl)
				state.discovery = discovery;
			store.save({ ...state, ...result });

			return result.tokens.access_token;
		} catch (error) {
			if (!(error instanceof TokenError)) throw error;

			if (
				error.message === 'invalid_client' ||
				error.message === 'unauthorized_client'
			) {
				delete state.clientInformation;
				delete state.discovery;
			} else if (error.message !== 'invalid_grant') return;
			delete state.tokens;
			delete state.tokensExpireAt;
			store.save(state);
		}
	});
}
