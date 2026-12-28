import {
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type {
	ExtensionContext,
	ExtensionEvents,
	ExtensionSlashCommand,
	ExtensionToggle,
	ExtensionTool,
	HarnessApi,
} from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import register_mcp from './registration.ts';
import {
	oauth_dir,
	oauth_file,
	oauth_fixture,
	test_file,
} from './test/oauth.ts';

const server = `
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
appendFileSync('events', '+');
const answers = {
	initialize: {
		protocolVersion: '2025-06-18', serverInfo: { name: 'local', version: '1' },
		capabilities: { tools: {} }, instructions: 'Local tools.'
	},
	'tools/list': { tools: ['echo', 'photo'].map(name => ({ name, inputSchema: { type: 'object' } })) },
	'tools/call': { content: [{ type: 'text', text: 'hello' }, { type: 'image', mimeType: 'image/png', data: 'YQ==' }] }
};
for await (const line of createInterface({ input: process.stdin })) {
	const { id, method } = JSON.parse(line);
	if (id !== undefined) console.log(JSON.stringify({ jsonrpc: '2.0', id, result: answers[method] }));
}
appendFileSync('events', '-');
`;

function load(cwd: string) {
	let trusted = false;
	const handlers: Partial<ExtensionEvents> = {};
	let tools: readonly ExtensionTool[] = [];
	let rows: readonly ExtensionToggle[] = [];
	let command!: ExtensionSlashCommand;
	let unsubscribe!: () => void;
	const open_url = vi.fn(async (_url: string) => false);
	const request_trust = vi.fn();

	const private_file = vi.fn<HarnessApi['helpers']['private_file']>(
		(path) => {
			mkdirSync(dirname(path), { recursive: true });

			return test_file(path);
		},
	);

	register_mcp({
		cwd,
		config_dir: cwd,
		trusted: () => trusted,
		request_trust,
		open_url,
		notify: (message) => {
			throw new Error(message);
		},
		helpers: { private_file },
		register_command(entry: ExtensionSlashCommand) {
			command = entry;
		},
		register_settings_group(group) {
			unsubscribe = group.subscribe((next) => {
				rows = next;
			});
		},
		register_tools(next) {
			tools = next;
		},
		on<E extends keyof ExtensionEvents>(
			event: E,
			handler: ExtensionEvents[E],
		) {
			handlers[event] = handler;
		},
	});
	expect(command.name).toBe('mcp');
	let closed = false;

	async function close() {
		if (closed) return;
		closed = true;
		unsubscribe();

		return handlers.dispose?.();
	}

	onTestFinished(close);

	return {
		open_url,
		private_file,
		request_trust,
		close,
		tools: () => tools,
		rows: () => rows,
		trust(value: boolean) {
			trusted = value;
			handlers.project_trust?.(value);
		},
		async run(
			args: string,
			panel: ExtensionContext['ui']['panel'] = async () => {
				throw new Error('Unexpected panel');
			},
		) {
			// SAFETY: command handlers here only read the panel and abort signal.
			return command.run(args, {
				ui: { panel },
				signal: new AbortController().signal,
			} as ExtensionContext);
		},
	};
}

test('registration declares the OAuth secrets even without active servers', () => {
	const dir = oauth_dir();
	const { private_file } = load(dir);
	const [path, options] = private_file.mock.calls[0];
	expect(path).toBe(oauth_file(dir).path);
	expect(options?.redact.map((field) => field.join('.'))).toEqual(
		expect.arrayContaining([
			'servers.*.tokens.access_token',
			'servers.*.tokens.refresh_token',
			'servers.*.tokens.id_token',
			'servers.*.clientInformation.client_secret',
			'servers.*.clientInformation.registration_access_token',
			'servers.*.codeVerifier',
			'servers.*.oauthState',
		]),
	);
});

test('lazy servers reuse discovery, start on first use and refresh after a configuration change', async () => {
	const cwd = oauth_dir();
	const events = () => readFileSync(join(cwd, 'events'), 'utf8');

	function configure(key: string) {
		writeFileSync(
			join(cwd, 'mcp.json'),
			JSON.stringify({
				mcpServers: {
					local: {
						command: process.execPath,
						args: ['--input-type=module', '-e', server],
						lazy: true,
						env: { KEY: key },
					},
				},
			}),
		);
	}

	configure('first-secret');
	const cold = load(cwd);
	await expect.poll(() => cold.tools().length).toBe(2);
	await cold.close();
	const warm = load(cwd);
	expect(warm.rows()[0].value).toBe('On │ 2 tools on demand');
	expect(events()).toBe('+-');
	expect(await warm.run('')).toMatchObject({
		sections: [{ rows: [{ value: 'cached, 2 tools' }] }],
	});

	const results = await Promise.all(
		warm
			.tools()
			.map((tool) => tool.run({}, new AbortController().signal)),
	);

	expect(results.map((r) => r.text)).toEqual(['hello', 'hello']);
	expect(events()).toBe('+-+');
	await warm.close();
	configure('new-secret');
	const changed = load(cwd);
	await expect
		.poll(() => changed.rows()[0].value)
		.toBe('On │ 2 tools');
	expect(events()).toBe('+-+-+');
	await changed.close();
});

test('project tools and settings follow trust, commands, saved toggles and unload', async () => {
	const cwd = oauth_dir();
	const folder = join(cwd, '.svarness');
	mkdirSync(folder);
	const path = join(folder, 'mcp.json');
	const events = join(cwd, 'events');
	writeFileSync(
		path,
		JSON.stringify({
			mcpServers: {
				local: {
					command: process.execPath,
					args: ['--input-type=module', '-e', server],
					toolExposure: { echo: 'direct' },
				},
			},
		}),
	);
	const host = load(cwd);
	expect(host.request_trust).toHaveBeenCalledOnce();
	expect(host.tools()).toEqual([]);
	expect(host.rows()).toEqual([]);
	expect(existsSync(events)).toBe(false);
	host.trust(true);
	await expect.poll(() => host.tools().length).toBe(2);
	expect(host.tools()).toMatchObject([
		{ name: 'mcp__local__echo', codemode: 'also' },
		{
			name: 'mcp__local__photo',
			codemode: 'only',
			group: { name: 'mcp__local', summary: 'Local tools.' },
		},
	]);
	expect(
		await host.tools()[1].run({}, new AbortController().signal),
	).toEqual({
		text: 'hello',
		images: [{ mime: 'image/png', data: 'YQ==' }],
	});
	expect(host.rows()[0].value).toBe('On │ 2 tools');
	expect(await host.run('')).toMatchObject({
		sections: [
			{
				rows: expect.arrayContaining([
					expect.objectContaining({
						label: 'local',
						value: 'connected, 2 tools',
						detail: 'project • codemode',
						tone: 'success',
					}),
				]),
			},
		],
	});
	await host.run('reconnect local');
	expect(readFileSync(events, 'utf8')).toBe('+-+');
	await host.rows()[0].toggle();
	expect(host.tools()).toEqual([]);
	expect(host.rows()[0].value).toBe('Off');
	expect(
		JSON.parse(readFileSync(path, 'utf8')).mcpServers.local.enabled,
	).toBe(false);
	await host.close();
	const next = load(cwd);
	next.trust(true);
	await expect.poll(() => next.rows()[0]?.value).toBe('Off');
	await next.rows()[0].toggle();
	expect(next.tools()).toHaveLength(2);
	expect(
		JSON.parse(readFileSync(path, 'utf8')).mcpServers.local.enabled,
	).toBeUndefined();
	next.trust(false);
	await expect
		.poll(() => readFileSync(events, 'utf8'))
		.toBe('+-+-+-');
	expect(next.tools()).toEqual([]);
	next.trust(true);
	await expect.poll(() => next.tools().length).toBe(2);
	await next.close();
	expect(readFileSync(events, 'utf8')).toBe('+-+-+-+-');
});

test('login cancellation, pasted redirect, server status and saved sign-in survive reload', async () => {
	const { dir } = await oauth_fixture();
	const host = load(dir);
	await expect
		.poll(() => host.rows()[0]?.value)
		.toBe('On │ needs sign-in');
	let cancel = true;

	const login = () =>
		host.run('login remote', async (prompt, signal) => {
			if (prompt.kind === 'busy')
				return new Promise((resolve) =>
					signal?.addEventListener(
						'abort',
						() => resolve(undefined),
						{ once: true },
					),
				);
			expect(prompt.kind).toBe('input');

			if (cancel) return;
			const page = host.open_url.mock.calls.at(-1)![0];
			const answer = await fetch(page, { redirect: 'manual' });

			return answer.headers.get('location') ?? undefined;
		});

	expect(await login()).toBe('Sign-in cancelled.');
	expect(host.tools()).toEqual([]);
	cancel = false;
	expect(await login()).toContain(
		'Signed in. remote (user): connected, 1 tool.',
	);
	expect(host.rows()[0].value).toBe('On │ 1 tool');
	await host.close();
	const next = load(dir);
	await expect
		.poll(() => next.tools().map(({ name }) => name))
		.toEqual(['mcp__remote__echo']);
});
