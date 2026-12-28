import { createHash } from 'node:crypto';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { oauth_dir, oauth_file } from '../test/oauth.ts';
import {
	mcp_auth_provider,
	McpOAuthAuthorizationRequiredError,
	sign_in_mcp,
	type OAuthChallenge,
} from './index.ts';
import { mcp_oauth_store } from './store.ts';

const url = 'https://remote.test/mcp';
const issuer = 'https://identity.test/team';

const metadata = {
	issuer,
	authorization_endpoint: `${issuer}/authorize`,
	token_endpoint: `${issuer}/token`,
	response_types_supported: ['code'],
	token_endpoint_auth_methods_supported: ['client_secret_post'],
};

const target = {
	name: 'remote',
	url,
	settings: {
		clientId: 'preset',
		clientSecret: 'from-env',
		scope: 'read',
	},
};

const tokens = { access_token: 'granted', token_type: 'Bearer' };

function intercept(reply: (request: Request) => Promise<Response>) {
	const mock = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation((input, init) =>
			reply(new Request(input, init)),
		);

	onTestFinished(() => mock.mockRestore());

	return mock;
}

test('401 supplies discovery and scope for explicit PKCE login with a configured client', async () => {
	const file = oauth_file(oauth_dir());
	let challenge: OAuthChallenge | undefined;

	const auth = mcp_auth_provider(
		file,
		target,
		(value) => (challenge = value),
	);

	let page: URLSearchParams;

	const mock = intercept(async (request) => {
		switch (request.url) {
			case url:
				return new Response(null, {
					status: 401,
					headers: {
						'WWW-Authenticate':
							'Bearer scope="read write", resource_metadata="https://remote.test/discover"',
					},
				});
			case 'https://remote.test/discover':
				return Response.json({
					resource: url,
					authorization_servers: [issuer],
				});
			case 'https://identity.test/.well-known/oauth-authorization-server/team':
				return Response.json(metadata);
			case metadata.token_endpoint: {
				const form = new URLSearchParams(await request.text());
				expect(form.get('client_secret')).toBe('from-env');
				expect(form.get('code')).toBe('pasted');
				expect(form.get('resource')).toBe(url);
				expect(form.get('redirect_uri')).toBe(
					page.get('redirect_uri'),
				);

				const hash = createHash('sha256')
					.update(form.get('code_verifier')!)
					.digest('base64url');

				expect(hash).toBe(page.get('code_challenge'));

				return Response.json(tokens);
			}

			default:
				throw new Error(`Unexpected request: ${request.url}`);
		}
	});

	await expect(auth.fetch(url)).rejects.toBeInstanceOf(
		McpOAuthAuthorizationRequiredError,
	);
	expect(mock).toHaveBeenCalledOnce();
	await sign_in_mcp(
		file,
		target,
		{
			open(value) {
				page = new URL(value).searchParams;
				expect(page.get('scope')).toBe('read write');
				expect(page.get('code_challenge_method')).toBe('S256');
				expect(page.get('resource')).toBe(url);
			},
			async paste() {
				return `${page.get('redirect_uri')}?code=pasted&state=${page.get('state')}`;
			},
		},
		challenge,
	);
	expect(await auth.token()).toBe('granted');
	expect(file.read()).not.toContain('from-env');
});

test('parallel 401s retry with one refresh, preserving the POST body and subsequent DELETE credentials', async () => {
	const file = oauth_file(oauth_dir());
	const store = mcp_oauth_store(file, target.name, url);
	store.save({
		serverUrl: url,
		discovery: {
			authorizationServerUrl: issuer,
			authorizationServerMetadata: metadata,
		},
		tokens: { ...tokens, access_token: 'old', refresh_token: 'keep' },
	});
	const auth = mcp_auth_provider(file, target, () => {});
	let refreshes = 0;
	const sent: string[] = [];
	intercept(async (request) => {
		if (request.url === metadata.token_endpoint) {
			refreshes++;

			return Response.json(tokens);
		}

		if (request.method === 'POST')
			expect(await request.text()).toBe('payload');

		if (request.headers.get('authorization') === 'Bearer old')
			return new Response(null, { status: 401 });
		expect(request.headers.get('authorization')).toBe(
			'Bearer granted',
		);
		sent.push(request.method);

		return new Response(null, { status: 204 });
	});
	await Promise.all([
		auth.fetch(url),
		auth.fetch(url, { method: 'POST', body: 'payload' }),
	]);
	await auth.fetch(url, { method: 'DELETE' });
	expect(sent.sort()).toEqual(['DELETE', 'GET', 'POST']);
	expect(refreshes).toBe(1);
	expect(store.load()?.tokens?.refresh_token).toBe('keep');
});

test('a rejected grant clears the pair and requires an explicit sign-in', async () => {
	const file = oauth_file(oauth_dir());
	const store = mcp_oauth_store(file, target.name, url);
	store.save({
		serverUrl: url,
		discovery: {
			authorizationServerUrl: issuer,
			authorizationServerMetadata: metadata,
		},
		tokens: { ...tokens, refresh_token: 'revoked' },
	});

	const mock = intercept(async (request) =>
		request.url === url
			? new Response(null, { status: 401 })
			: Response.json({ error: 'invalid_grant' }, { status: 400 }),
	);

	const auth = mcp_auth_provider(file, target, () => {});
	await expect(auth.fetch(url)).rejects.toBeInstanceOf(
		McpOAuthAuthorizationRequiredError,
	);
	expect(mock).toHaveBeenCalledTimes(2);
	expect(store.load()?.tokens).toBeUndefined();
});

test('neither an unrelated URL nor a cleartext token endpoint receives credentials', async () => {
	const file = oauth_file(oauth_dir());
	mcp_oauth_store(file, target.name, url).save({
		serverUrl: url,
		discovery: {
			authorizationServerUrl: issuer,
			authorizationServerMetadata: {
				...metadata,
				token_endpoint: 'http://identity.test/token',
			},
		},
		tokens: { ...tokens, refresh_token: 'keep' },
	});

	const mock = intercept(async (request) => {
		if (request.url === url)
			return new Response(null, { status: 401 });
		expect(request.headers.has('authorization')).toBe(false);

		return new Response(null);
	});

	const auth = mcp_auth_provider(file, target, () => {});
	await auth.fetch('https://another.test/');
	await expect(auth.fetch(url)).rejects.toThrow('non-HTTPS');
	expect(mock).toHaveBeenCalledTimes(2);
});

test('discovery checks the issuer before opening a login page', async () => {
	const file = oauth_file(oauth_dir());
	intercept(async (request) =>
		request.url.startsWith(issuer) ||
		request.url.includes('oauth-authorization-server')
			? Response.json({
					...metadata,
					issuer: 'https://different.test',
				})
			: Response.json({
					resource: url,
					authorization_servers: [issuer],
				}),
	);
	const open = vi.fn();
	await expect(
		sign_in_mcp(file, target, { open, paste: async () => undefined }),
	).rejects.toThrow('issuer mismatch');
	expect(open).not.toHaveBeenCalled();
});
