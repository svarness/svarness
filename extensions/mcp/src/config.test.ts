import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionJsonObject } from 'svarness';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { load_mcp } from './config.ts';

function load(
	user: ExtensionJsonObject,
	project: ExtensionJsonObject = {},
	trusted = false,
) {
	const dir = mkdtempSync(join(tmpdir(), 'mcp-config-'));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true }));

	const files = {
		user: join(dir, 'user.json'),
		project: join(dir, 'project.json'),
	};

	writeFileSync(files.user, JSON.stringify({ mcpServers: user }));
	writeFileSync(
		files.project,
		JSON.stringify({ mcpServers: project }),
	);

	return load_mcp(files, dir, {}, trusted);
}

const url = 'https://example.com/mcp';

test('lazy is opt-in on full stdio and HTTP entries', () => {
	const { servers, problems } = load(
		{
			local: { command: 'run', lazy: true },
			default: { url },
			eager: { command: 'run', lazy: false },
			invalid: { url, lazy: 'false' },
		},
		{ remote: { url, lazy: true } },
		true,
	);

	expect(servers.map((s) => [s.name, s.lazy])).toEqual([
		['local', true],
		['default', undefined],
		['eager', false],
		['remote', true],
	]);
	expect(problems).toEqual([
		expect.stringContaining('"invalid": lazy must be a boolean'),
	]);
});

test('an untrusted project cannot change when a user server connects', () => {
	const { servers, untrusted } = load(
		{ later: { url, lazy: true }, now: { command: 'run' } },
		{ later: { lazy: false }, now: { lazy: true } },
	);

	expect(untrusted).toEqual(['later', 'now']);
	expect(servers.map((s) => s.lazy)).toEqual([true, undefined]);
});

test('transport selection checks only the selected fields and reports invalid maps', () => {
	const { servers, problems } = load({
		web: { url, command: 'ignored', args: [1] },
		local: { type: 'stdio', command: 'run', url, headers: [] },
		bad_env: { command: 'run', env: [] },
		bad_headers: { url, headers: { token: 123 } },
	});

	expect(servers.map((s) => s.kind)).toEqual(['http', 'stdio']);
	expect(problems).toEqual([
		expect.stringContaining('env must map names to strings'),
		expect.stringContaining('headers must map names to strings'),
	]);
});

test('OAuth accepts loopback callbacks and reports mismatched ports, registration and metadata errors', () => {
	const callback_url = 'http://[::1]:8123/callback';

	const { servers, problems } = load({
		valid: {
			url,
			oauth: { callbackUrl: callback_url, callbackPort: 8123 },
		},
		port: {
			url,
			oauth: { callbackUrl: callback_url, callbackPort: 8124 },
		},
		query: { url, oauth: { callbackUrl: `${callback_url}?a=b` } },
		registration: { url, oauth: { clientRegistration: 'cimd' } },
		metadata: {
			url,
			oauth: { authServerMetadataUrl: 'http://example.com' },
		},
	});

	expect(servers).toMatchObject([
		{ oauth: { callbackUrl: callback_url, callbackPort: 8123 } },
	]);
	expect(problems).toEqual([
		expect.stringContaining(
			'oauth.callbackUrl and oauth.callbackPort name different ports',
		),
		expect.stringContaining('without query or fragment'),
		expect.stringContaining(
			'oauth.clientRegistration "cimd" is not supported',
		),
		expect.stringContaining(
			'oauth.authServerMetadataUrl must be an https URL',
		),
	]);
});
