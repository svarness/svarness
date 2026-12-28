import * as v from 'valibot';
import {
	is_oauth_endpoint,
	type McpOAuthSettings,
} from '../config.ts';
import { LATEST_PROTOCOL_VERSION } from '../versions.ts';
import {
	authorization_metadata,
	resource_metadata,
} from './state.ts';
import type { McpOAuthState } from './store.ts';

export type Discovery = NonNullable<McpOAuthState['discovery']>;

export type OAuthChallenge = {
	resource_metadata_url?: URL;
	scope?: string;
	error?: string;
	error_description?: string;
};

export function oauth_challenge(headers: Headers): OAuthChallenge {
	const header = headers.get('www-authenticate');

	if (!header || !/^(Bearer|DPoP)\s/i.test(header)) return {};

	const field = (name: string) => {
		const pattern = new RegExp(
			String.raw`(?:^|[,\s])${name}=(?:"([^"]*)"|([^,\s]+))`,
			'i',
		);

		const match = header.match(pattern);

		return match?.[1] || match?.[2];
	};

	const metadata = field('resource_metadata');

	return {
		resource_metadata_url: metadata
			? (URL.parse(metadata) ?? undefined)
			: undefined,
		scope: field('scope'),
		error: field('error'),
		error_description: field('error_description'),
	};
}

// Bound individual requests even when no UI is waiting for the refresh.
export function oauth_fetch(url: URL, init: RequestInit) {
	const timeout = AbortSignal.timeout(15_000);

	const signal = init.signal
		? AbortSignal.any([init.signal, timeout])
		: timeout;

	return fetch(url, { ...init, signal });
}

export function secure_endpoint(value: string | URL) {
	const url = new URL(value);

	if (is_oauth_endpoint(url)) return url;
	throw new Error(
		'Refusing to send OAuth credentials to a non-HTTPS endpoint.',
	);
}

async function metadata(urls: URL[], signal?: AbortSignal) {
	for (const url of urls) {
		const response = await oauth_fetch(url, {
			headers: {
				Accept: 'application/json',
				'MCP-Protocol-Version': LATEST_PROTOCOL_VERSION,
			},
			signal,
		});

		if (response.ok) return response.json();
		await response.body?.cancel();
		const { status } = response;

		if (status !== 502 && (status < 400 || status >= 500))
			throw new Error(`HTTP ${status} loading OAuth metadata.`);
	}
}

const trim_slash = (value: string) => value.replace(/\/$/, '');

async function discover_issuer(issuer: string, signal?: AbortSignal) {
	const { origin, pathname } = new URL(issuer);
	const path = trim_slash(pathname);

	const urls = [
		new URL(`/.well-known/oauth-authorization-server${path}`, origin),
		new URL(`/.well-known/openid-configuration${path}`, origin),
	];

	if (path)
		urls.push(
			new URL(`${origin}${path}/.well-known/openid-configuration`),
		);
	const value = await metadata(urls, signal);

	if (value === undefined) return;

	const server = v.parse(authorization_metadata, value);

	if (trim_slash(server.issuer) !== trim_slash(issuer))
		throw new Error('OAuth issuer mismatch.');

	return server;
}

async function discover_resource(
	server: URL,
	challenge?: URL,
	signal?: AbortSignal,
) {
	const root = new URL(
		'/.well-known/oauth-protected-resource',
		server,
	);

	const path = trim_slash(server.pathname);

	const urls = challenge
		? [challenge]
		: path
			? [new URL(root.href + path), root]
			: [root];

	const value = await metadata(urls, signal);

	if (value !== undefined) return v.parse(resource_metadata, value);
}

export async function discover(
	state: McpOAuthState,
	settings: McpOAuthSettings,
	challenge?: OAuthChallenge,
	signal?: AbortSignal,
): Promise<Discovery> {
	const server = new URL(state.serverUrl);
	const override = settings.authServerMetadataUrl;
	const cached = override ? undefined : state.discovery;
	const resource_metadata_url = challenge?.resource_metadata_url;

	const protected_resource = cached
		? cached.resourceMetadata
		: await discover_resource(server, resource_metadata_url, signal);

	if (protected_resource) {
		const resource = new URL(protected_resource.resource);

		if (
			resource.origin !== server.origin ||
			!`${trim_slash(server.pathname)}/`.startsWith(
				`${trim_slash(resource.pathname)}/`,
			)
		)
			throw new Error(
				'Protected resource does not match the MCP server.',
			);
	}

	const issuer =
		cached?.authorizationServerUrl ??
		protected_resource?.authorization_servers?.[0] ??
		new URL('/', server).href;

	const issuer_metadata = override
		? v.parse(
				authorization_metadata,
				await metadata([secure_endpoint(override)], signal),
			)
		: (cached?.authorizationServerMetadata ??
			(await discover_issuer(issuer, signal)));

	return {
		authorizationServerUrl: issuer_metadata?.issuer ?? issuer,
		authorizationServerMetadata: issuer_metadata,
		resourceMetadata: protected_resource,
		resourceMetadataUrl:
			cached?.resourceMetadataUrl ?? resource_metadata_url?.href,
	};
}
