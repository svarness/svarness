import { rejects } from 'node:assert/strict';
import {
	existsSync,
	readFileSync,
	statSync,
	utimesSync,
	writeFileSync,
} from 'node:fs';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { start_fake_oauth_server } from '../fake-oauth-server.ts';
import type { McpSession } from '../session.ts';
import {
	oauth_dir,
	oauth_file,
	oauth_session,
} from '../test/oauth.ts';
import { forget_mcp_sign_in, mcp_oauth_store } from './store.ts';

const browser = {
	open: (url: string) => void fetch(url),
	paste: () => new Promise<undefined>(() => undefined),
};

const remote_state = (s: McpSession) =>
	s.status().find((x) => x.name === 'remote')?.state;

async function signed_in() {
	const { session } = await oauth_session();
	await session.sign_in('remote', browser);

	return session;
}

test('loopback sign-in connects, stores tokens 0600 and survives a new session', async () => {
	const { session, file, start } = await oauth_session();
	expect(session.status()[0]).toEqual({
		name: 'remote',
		source: 'user',
		state: 'sign-in',
		tools: 0,
		exposure: 'codemode',
	});

	let page = '';
	await session.sign_in('remote', {
		...browser,
		open(url) {
			page = url;
			browser.open(url);
		},
	});
	expect(new URL(page).searchParams.get('scope')).toBe('tools');
	expect(remote_state(session)).toBe('connected');
	expect(session.tools().map((t) => t.name)).toEqual([
		'mcp__remote__echo',
	]);

	const { path } = file;
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(readFileSync(path, 'utf8')).toContain('access-code-1');
	expect(file.read()).toContain('refresh-1');
	await session.stop();
	expect(remote_state(await start())).toBe('connected');
});

test('cancelling a sign-in stops it and stores nothing', async () => {
	const { session, file } = await oauth_session();
	const controller = new AbortController();
	await rejects(
		session.sign_in('remote', {
			...browser,
			open: () => controller.abort(),
			signal: controller.signal,
		}),
	);

	if (existsSync(file.path))
		expect(file.read()).not.toContain('access_token');
	expect(remote_state(session)).toBe('sign-in');
});

test('sign-out forgets the tokens and the server asks again', async () => {
	const s = await signed_in();
	expect(await s.sign_out('remote')).toBe(true);
	expect(remote_state(s)).toBe('sign-in');
	expect(s.tools()).toEqual([]);
	expect(await s.sign_out('remote')).toBe(false);
});

test('local servers and unknown names cannot sign in', async () => {
	const { session } = await oauth_session();
	expect(() => session.check_sign_in('local')).toThrow(
		'local server',
	);
	expect(() => session.check_sign_in('nope')).toThrow(
		'No MCP server nope',
	);
});

test('enable, disable and reconnect keep the sign-in', async () => {
	const s = await signed_in();
	await s.set_enabled('remote', false);
	expect(remote_state(s)).toBe('disabled');
	expect(s.tools()).toEqual([]);

	await s.set_enabled('remote', true);
	expect(remote_state(s)).toBe('connected');

	await s.reconnect('remote');
	expect(s.tools().map((t) => t.name)).toEqual(['mcp__remote__echo']);
});

test('restart keeps a sign-in and connects with it', async () => {
	const s = await signed_in();
	await s.restart();
	expect(remote_state(s)).toBe('connected');
});

test('invalid sign-ins are not used or rewritten', async () => {
	const file = oauth_file(oauth_dir());
	const { path } = file;
	const url = 'https://example.test/mcp';
	const store = mcp_oauth_store(file, 'remote', url);
	const tokens = { access_token: 'secret', token_type: 'Bearer' };

	for (const invalid of [
		{ serverUrl: 'https://other.test/mcp' },
		{ tokens: { access_token: 'secret' } },
		{ tokens: { ...tokens, expires_in: 'later' } },
		{ tokensExpireAt: 'never' },
		{ clientInformation: { client_id: 'id', redirect_uris: [1] } },
		{ discovery: { authorizationServerUrl: 'file:///tmp' } },
		{
			discovery: {
				authorizationServerUrl: url,
				resourceMetadata: {},
			},
		},
	]) {
		const state = { serverUrl: url, tokens, ...invalid };
		writeFileSync(
			path,
			JSON.stringify({ servers: { [`remote ${url}`]: state } }),
		);
		expect(await store.load()).toBeUndefined();
		expect(file.read()).toContain('secret');
	}
});

test('forget_mcp_sign_in on a missing file is false', async () => {
	const file = oauth_file(oauth_dir());
	expect(await forget_mcp_sign_in(file, 'x', 'https://x')).toBe(
		false,
	);
});

test('a refresh lock left by a dead process is taken over', async () => {
	const file = oauth_file(oauth_dir());
	const { path } = file;
	file.write('{}');
	const old = new Date(Date.now() - 120_000);

	writeFileSync(`${path}.lock`, '1');
	utimesSync(`${path}.lock`, old, old);

	const store = mcp_oauth_store(
		file,
		'remote',
		'https://example.test',
	);

	expect(await store.with_refresh_lock(async () => 'ran')).toBe(
		'ran',
	);
	expect(existsSync(`${path}.lock`)).toBe(false);
});

test('a trusted project server with a user server name keeps its own sign-in', async () => {
	const { session, project, file, start } = await oauth_session();

	const other = await start_fake_oauth_server();
	onTestFinished(() => other.stop());
	writeFileSync(
		project,
		JSON.stringify({ mcpServers: { remote: { url: other.url } } }),
	);
	await session.sign_in('remote', browser);
	await session.stop();

	const trusted = await start(true);
	expect(remote_state(trusted)).toBe('sign-in');
	await trusted.sign_in('remote', browser);
	expect(remote_state(trusted)).toBe('connected');
	expect(Object.keys(JSON.parse(file.read()).servers)).toHaveLength(
		2,
	);

	const user = await start();
	expect(remote_state(user)).toBe('connected');

	expect(await trusted.sign_out('remote')).toBe(true);
	expect(remote_state(trusted)).toBe('sign-in');
	await user.reconnect('remote');
	expect(remote_state(user)).toBe('connected');
});
