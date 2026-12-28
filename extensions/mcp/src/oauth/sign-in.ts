import { createHash, randomBytes } from 'node:crypto';
import { aborted } from 'node:util';
import type { ExtensionPrivateFile } from 'svarness';
import * as v from 'valibot';
import type { McpOAuthSettings } from '../config.ts';
import {
	discover,
	oauth_fetch,
	type Discovery,
	type OAuthChallenge,
} from './discovery.ts';
import type { McpOAuthTarget } from './index.ts';
import {
	listen_for_sign_in,
	McpSignInCancelledError,
} from './loopback.ts';
import { oauth_client } from './state.ts';
import {
	mcp_oauth_store,
	McpRefreshLockBusyError,
	type McpOAuthState,
} from './store.ts';
import {
	exchange,
	oauth_client_for,
	refresh_tokens,
} from './tokens.ts';

export type McpSignInUi = {
	open: (url: string) => void;
	paste: (signal: AbortSignal) => Promise<string | undefined>;
	signal?: AbortSignal;
};

async function register(
	settings: McpOAuthSettings,
	discovery: Discovery,
	redirect_uri: string,
	scope?: string,
	signal?: AbortSignal,
) {
	const metadata = discovery.authorizationServerMetadata;

	if (metadata && !metadata.registration_endpoint)
		throw new Error(
			'Authorization server does not support dynamic client registration.',
		);

	const url = new URL(
		metadata?.registration_endpoint ?? '/register',
		discovery.authorizationServerUrl,
	);

	const response = await oauth_fetch(url, {
		method: 'POST',
		headers: {
			Accept: 'application/json',
			'Content-Type': 'application/json',
		},
		body: JSON.stringify({
			client_name: settings.clientName ?? 'svarness',
			application_type: 'native',
			redirect_uris: [redirect_uri],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			scope,
		}),
		signal,
	});

	if (!response.ok)
		throw new Error(
			`OAuth client registration failed: HTTP ${response.status}.`,
		);

	return v.parse(oauth_client, await response.json());
}

function requested_scope(
	settings: McpOAuthSettings,
	discovery: Discovery,
	stored: McpOAuthState,
	challenge?: OAuthChallenge,
) {
	const granted =
		challenge?.error === 'insufficient_scope'
			? stored.tokens?.scope
			: undefined;

	const scopes = [settings.scope, granted, challenge?.scope].flatMap(
		(value) => value?.split(/\s+/).filter(Boolean) ?? [],
	);

	return (
		[...new Set(scopes)].join(' ') ||
		discovery.resourceMetadata?.scopes_supported?.join(' ')
	);
}

async function sign_in(
	file: ExtensionPrivateFile,
	target: McpOAuthTarget,
	ui: McpSignInUi,
	challenge?: OAuthChallenge,
) {
	const { settings, url, name } = target;
	const { signal } = ui;
	signal?.throwIfAborted();
	const store = mcp_oauth_store(file, name, url);
	const existing = store.load()?.tokens;

	if (
		existing?.refresh_token &&
		challenge?.error !== 'insufficient_scope'
	) {
		try {
			const pending = refresh_tokens(
				store,
				settings,
				existing.access_token,
				challenge,
			);

			const access = signal
				? await Promise.race([pending, aborted(signal, pending)])
				: await pending;

			signal?.throwIfAborted();

			if (access) return;
		} catch (error) {
			if (!(error instanceof McpRefreshLockBusyError)) throw error;
		}
	}

	signal?.throwIfAborted();
	const stored = store.load() ?? { serverUrl: new URL(url).href };

	const discovery = await discover(
		stored,
		settings,
		challenge,
		signal,
	);

	const metadata = discovery.authorizationServerMetadata;

	if (metadata && !metadata.response_types_supported.includes('code'))
		throw new Error(
			'Authorization server does not support authorization codes.',
		);

	if (
		metadata?.code_challenge_methods_supported &&
		!metadata.code_challenge_methods_supported.includes('S256')
	)
		throw new Error(
			'Authorization server does not support PKCE S256.',
		);

	const loopback = await listen_for_sign_in(settings, stored);

	try {
		const redirect_uri = loopback.redirect_url;

		const scope = requested_scope(
			settings,
			discovery,
			stored,
			challenge,
		);

		const previous = stored.clientInformation;

		const reusable = previous?.redirect_uris?.includes(redirect_uri)
			? previous
			: undefined;

		const client =
			oauth_client_for(settings, reusable) ??
			(await register(
				settings,
				discovery,
				redirect_uri,
				scope,
				signal,
			));

		const state = randomBytes(32).toString('base64url');
		const code_verifier = randomBytes(32).toString('base64url');

		const page = new URL(
			metadata?.authorization_endpoint ?? '/authorize',
			discovery.authorizationServerUrl,
		);

		const params = page.searchParams;
		params.set('response_type', 'code');
		params.set('client_id', client.client_id);
		params.set('redirect_uri', redirect_uri);
		params.set('state', state);
		params.set('code_challenge_method', 'S256');
		params.set(
			'code_challenge',
			createHash('sha256').update(code_verifier).digest('base64url'),
		);

		if (scope) params.set('scope', scope);

		if (scope?.split(/\s+/).includes('offline_access'))
			params.set('prompt', 'consent');

		if (discovery.resourceMetadata)
			params.set('resource', discovery.resourceMetadata.resource);

		// Leave the verifier in memory. A second login or logout supersedes this response.
		signal?.throwIfAborted();
		await store.with_refresh_lock(async () => {
			signal?.throwIfAborted();
			store.save({
				...store.load(),
				serverUrl: stored.serverUrl,
				oauthState: state,
			});
		});
		ui.open(page.href);
		const code = await loopback.wait(state, ui, metadata);

		const result = await exchange(
			client,
			discovery,
			{
				grant_type: 'authorization_code',
				code,
				code_verifier,
				redirect_uri,
			},
			scope,
			signal,
		);

		await store.with_refresh_lock(async () => {
			signal?.throwIfAborted();
			const current = store.load();

			if (current?.oauthState !== state)
				throw new Error(
					'This MCP sign-in was superseded. Sign in again.',
				);
			delete current.oauthState;
			delete current.codeVerifier;
			store.save({
				...current,
				clientInformation: settings.clientId ? undefined : client,
				discovery: settings.authServerMetadataUrl
					? undefined
					: discovery,
				...result,
			});
		});
	} finally {
		await loopback.close();
	}
}

export async function sign_in_mcp(
	file: ExtensionPrivateFile,
	target: McpOAuthTarget,
	ui: McpSignInUi,
	challenge?: OAuthChallenge,
) {
	try {
		await sign_in(file, target, ui, challenge);
	} catch (error) {
		if (ui.signal?.aborted) throw new McpSignInCancelledError();
		throw error;
	}
}
