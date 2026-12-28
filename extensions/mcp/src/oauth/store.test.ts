import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { oauth_dir, oauth_file } from '../test/oauth.ts';
import { mcp_auth_provider } from './index.ts';
import { forget_mcp_sign_in, mcp_oauth_store } from './store.ts';

const url = 'https://example.test/mcp';
const key = `remote ${url}`;

const expired = {
	serverUrl: url,
	clientInformation: { client_id: 'test-client' },
	discovery: {
		authorizationServerUrl: url,
		authorizationServerMetadata: {
			issuer: url,
			authorization_endpoint: `${url}/authorize`,
			token_endpoint: `${url}/token`,
			response_types_supported: ['code'],
		},
	},
	tokens: {
		access_token: 'old-access',
		refresh_token: 'old-refresh',
		token_type: 'Bearer',
	},
	tokensExpireAt: 1,
};

const rotated = {
	access_token: 'new-access',
	refresh_token: 'new-refresh',
	token_type: 'Bearer',
	expires_in: 3600,
};

function refresh_fixture() {
	const file = oauth_file(oauth_dir());

	const siblings = {
		broken: { tokens: 1 },
		[`other ${url}`]: expired,
	};

	file.write(
		JSON.stringify({
			version: 1,
			servers: { [key]: expired, ...siblings },
		}),
	);

	const fetch = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async () => Response.json(rotated));

	onTestFinished(() => fetch.mockRestore());

	const refresh = () =>
		mcp_auth_provider(
			file,
			{ name: 'remote', url, settings: {} },
			() => {},
		).token();

	return { file, siblings, fetch, refresh };
}

test('two providers refresh an expired sign-in once without losing metadata or invalid siblings', async () => {
	const { file, siblings, fetch, refresh } = refresh_fixture();
	expect(await Promise.all([refresh(), refresh()])).toEqual([
		'new-access',
		'new-access',
	]);
	expect(fetch).toHaveBeenCalledOnce();
	const saved = JSON.parse(file.read());
	expect(saved.servers[key].tokensExpireAt).toBeGreaterThan(
		Date.now(),
	);
	expect(saved.servers[key].tokens).toEqual(rotated);
	expect(saved.servers[key].clientInformation).toEqual(
		expired.clientInformation,
	);
	expect(await forget_mcp_sign_in(file, 'remote', url)).toBe(true);
	expect(JSON.parse(file.read())).toEqual({
		version: 1,
		servers: siblings,
	});
});

test('logout waits for a late refresh and removes the rotated pair', async () => {
	const { file, siblings, fetch, refresh } = refresh_fixture();
	let logout: Promise<boolean> | undefined;
	fetch.mockImplementationOnce(async () => {
		logout = forget_mcp_sign_in(file, 'remote', url);

		return Response.json(rotated);
	});
	await refresh();
	expect(await logout).toBe(true);
	expect(JSON.parse(file.read()).servers).toEqual(siblings);
});

test('an interrupted update leaves the old pair intact and retry edits the latest document', async () => {
	const { file, siblings } = refresh_fixture();
	const store = mcp_oauth_store(file, 'remote', url);
	const before = file.read();
	const save = () => store.save({ ...expired, tokens: rotated });
	file.update = (change) => {
		change(before);
		throw new Error('Interrupted before replacement');
	};

	expect(save).toThrow('Interrupted');
	expect(file.read()).toBe(before);
	file.update = (change) => {
		const latest = JSON.parse(before);
		latest.servers.extra = { saved: 'elsewhere' };
		file.write(change(JSON.stringify(latest)));
	};

	await save();
	expect(JSON.parse(file.read()).servers).toEqual({
		...siblings,
		extra: { saved: 'elsewhere' },
		[key]: { ...expired, tokens: rotated },
	});
});

test('invalid documents are not treated as empty stores on save or logout', async () => {
	const file = oauth_file(oauth_dir());
	const store = mcp_oauth_store(file, 'remote', url);

	for (const text of [
		'{"servers":',
		'[]',
		'{"servers":[]}',
		'{"servers":null}',
	]) {
		file.write(text);
		expect(await store.load()).toBeUndefined();
		expect(() => store.save(expired)).toThrow(
			'Invalid MCP sign-in file',
		);
		await expect(
			forget_mcp_sign_in(file, 'remote', url),
		).rejects.toThrow();
		expect(file.read()).toBe(text);
	}
});
