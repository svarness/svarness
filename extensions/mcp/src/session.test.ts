import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExtensionJson, ExtensionJsonObject } from 'svarness';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import {
	expand_env,
	load_mcp,
	type McpFiles,
	type McpServer,
} from './config.ts';
import { save_mcp_enabled } from './save.ts';
import { McpSession } from './session.ts';
import { fake_server as shared_server } from './test/server.ts';

let dir: string;
let files: McpFiles;

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'mcp-'));
	mkdirSync(join(dir, 'project', '.svarness'), { recursive: true });
	files = {
		user: join(dir, 'user.json'),
		project: join(dir, 'project', '.svarness', 'mcp.json'),
	};
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const write = (path: string, value: ExtensionJson) =>
	writeFileSync(path, JSON.stringify(value));

test('load: a missing file is no servers and no problem', () => {
	expect(load_mcp(files, dir, {})).toEqual({
		servers: [],
		problems: [],
		untrusted: [],
	});
});

test('load: a project entry only sets enabled and timeout', () => {
	write(files.user, {
		mcpServers: {
			a: { command: 'user-a', args: ['x'] },
			b: { url: 'https://example.com/mcp' },
		},
	});
	write(files.project, {
		mcpServers: { a: { enabled: false }, b: { timeout: 5 } },
	});
	const { servers, problems } = load_mcp(files, dir, {});

	expect(problems).toEqual([]);
	expect(servers[0]).toMatchObject({
		name: 'a',
		command: 'user-a',
		args: ['x'],
		enabled: false,
	});
	expect(servers[1]).toMatchObject({ name: 'b', timeout_ms: 5000 });
});

const project_entries = () => {
	write(files.user, {
		mcpServers: {
			a: { command: 'user-a' },
			b: { command: 'user-b' },
		},
	});
	write(files.project, {
		mcpServers: {
			a: { command: 'project-a' },
			b: { enabled: false },
			c: { command: 'new' },
			d: { enabled: false },
		},
	});
};

test('load: untrusted, project entries that add or change what runs are skipped', () => {
	project_entries();
	const { servers, problems, untrusted } = load_mcp(files, dir, {});

	expect(
		servers.map((s) => [
			s.name,
			s.kind === 'stdio' && s.command,
			s.enabled,
		]),
	).toEqual([
		['a', 'user-a', true],
		['b', 'user-b', false],
	]);
	expect(untrusted).toEqual(['a', 'c', 'd']);
	expect(problems).toHaveLength(3);
	expect(problems.every((p) => p.includes('/trust'))).toBe(true);
});

test('load: trusted, project entries add servers and replace by name', () => {
	project_entries();

	const { servers, problems, untrusted } = load_mcp(
		files,
		dir,
		{},
		true,
	);

	expect(
		servers.map((s) => [
			s.name,
			s.source,
			s.kind === 'stdio' && s.command,
			s.enabled,
		]),
	).toEqual([
		['a', 'project', 'project-a', true],
		['b', 'user', 'user-b', false],
		['c', 'project', 'new', true],
	]);
	expect(untrusted).toEqual([]);
	expect(problems).toHaveLength(1);
	expect(problems[0]).toContain('"d"');
});

test('load: expands ${VAR} in env and headers, resolves cwd', () => {
	write(files.user, {
		mcpServers: {
			local: {
				command: 'srv',
				env: { TOKEN: 'Bearer ${T}' },
				cwd: 'sub',
			},
			remote: {
				url: 'https://example.com/mcp',
				headers: { Authorization: 'Bearer ${T}' },
			},
		},
	});
	const { servers } = load_mcp(files, '/work', { T: 'secret' });

	expect(servers[0]).toMatchObject({
		env: { TOKEN: 'Bearer secret' },
		cwd: '/work/sub',
	});
	expect(servers[1]).toMatchObject({
		headers: { Authorization: 'Bearer secret' },
	});
	expect(expand_env('${NOPE}', {})).toEqual({
		ok: false,
		error: '${NOPE} is not set',
	});
});

test('load: bad entries and files are reported and skipped', () => {
	write(files.user, {
		mcpServers: {
			good: { command: 'ok' },
			nothing: {},
			unset: { command: 'x', env: { K: '${MISSING}' } },
			both: {
				url: 'https://example.com/mcp',
				headers: { authorization: 'Bearer x' },
				oauth: {},
			},
			off: { command: 'y', enabled: false },
		},
	});
	writeFileSync(files.project, '{ not json');
	const { servers, problems } = load_mcp(files, dir, {});

	expect(servers.map((s) => [s.name, s.enabled])).toEqual([
		['good', true],
		['off', false],
	]);
	expect(problems).toHaveLength(4);
	expect(problems.join('\n')).toContain('${MISSING} is not set');
	expect(problems.join('\n')).toContain(
		'set either an Authorization header or oauth',
	);
	expect(problems.join('\n')).toContain(files.project);
});

test('load: oauth settings are passed on; an Authorization header turns OAuth off', () => {
	write(files.user, {
		mcpServers: {
			signed: {
				url: 'https://example.com/mcp',
				oauth: {
					clientId: 'id',
					clientSecret: '${SECRET}',
					callbackPort: 8123,
					scope: 'read',
					clientRegistration: 'dcr',
					authServerMetadataUrl: 'https://auth.example.com/meta',
				},
			},
			plain: { url: 'https://example.com/mcp' },
			keyed: {
				url: 'https://example.com/mcp',
				headers: { Authorization: 'Bearer k' },
			},
			bad: {
				url: 'https://example.com/mcp',
				oauth: { clientSecret: '${NOPE}' },
			},
		},
	});
	const { servers, problems } = load_mcp(files, dir, { SECRET: 's' });

	expect(servers.map((s) => s.kind === 'http' && s.oauth)).toEqual([
		{
			clientId: 'id',
			clientSecret: 's',
			callbackPort: 8123,
			scope: 'read',
			clientRegistration: 'dcr',
			authServerMetadataUrl: new URL('https://auth.example.com/meta'),
		},
		{},
		undefined,
	]);
	expect(problems.join('\n')).toContain(
		'oauth.clientSecret: ${NOPE} is not set',
	);
});

test('load: a file without mcpServers is a problem', () => {
	write(files.user, { servers: {} });

	expect(load_mcp(files, dir, {}).problems).toHaveLength(1);
});

const sum_tool: ExtensionJsonObject = {
	name: 'sum',
	description: 'Adds',
	inputSchema: { properties: { a: { type: 'number' } } },
};

function fake_server(
	tools: ExtensionJsonObject[],
	call: (params: ExtensionJsonObject) => ExtensionJsonObject,
	instructions?: string,
) {
	return shared_server(
		{ tools: {} },
		(method, params) =>
			method === 'tools/list'
				? { tools }
				: method === 'tools/call'
					? call(params)
					: {},
		instructions,
	);
}

function session(
	transports: Record<string, () => ReturnType<typeof fake_server>>,
) {
	write(files.user, {
		mcpServers: Object.fromEntries(
			Object.keys(transports).map((name) => [
				name,
				{ command: 'unused' },
			]),
		),
	});

	return new McpSession({
		cwd: dir,
		files,
		env: {},
		create_transport: (server: McpServer) =>
			transports[server.name]!(),
	});
}

test('session: connected servers offer wrapped tools', async () => {
	const calls: ExtensionJson[] = [];

	const s = session({
		files: () =>
			fake_server([sum_tool], (params) => {
				calls.push([params.name, params.arguments]);

				const reply: ExtensionJsonObject = {
					content: [
						{ type: 'text', text: 'one' },
						{ type: 'text', text: 'two' },
						{ type: 'image', data: 'x', mimeType: 'image/png' },
					],
				};

				return reply;
			}),
	});

	await s.start();
	const [tool] = s.tools();

	expect(s.status()).toEqual([
		{
			name: 'files',
			source: 'user',
			state: 'connected',
			tools: 1,
			exposure: 'codemode',
		},
	]);
	expect(tool!.name).toBe('mcp__files__sum');
	expect(tool!.description).toContain('Adds');
	expect(tool!.parameters).toEqual({
		type: 'object',
		properties: { a: { type: 'number' } },
	});

	const result = await tool!.run(
		{ a: 1 },
		new AbortController().signal,
	);

	expect(calls).toEqual([['sum', { a: 1 }]]);
	expect(result.is_error).toBeUndefined();
	expect(result.text).toBe('one\ntwo');
	expect(result.images).toEqual([{ data: 'x', mime: 'image/png' }]);
	await s.stop();
});

test('session: isError sets is_error; a schema without properties gets them', async () => {
	const s = session({
		x: () =>
			fake_server([{ name: 't', inputSchema: {} }], () => ({
				content: [{ type: 'text', text: 'boom' }],
				isError: true,
			})),
	});

	await s.start();
	const [tool] = s.tools();
	const result = await tool!.run({}, new AbortController().signal);

	expect(tool!.parameters).toEqual({
		type: 'object',
		properties: {},
	});
	expect(result).toEqual({ text: 'boom', is_error: true });
	await s.stop();
});

test('session: one failing server does not stop the others', async () => {
	const s = session({
		bad: () => {
			throw new Error('spawn failed');
		},
		good: () => fake_server([sum_tool], () => ({ content: [] })),
	});

	await s.start();

	expect(s.status().map((x) => [x.name, x.state, x.error])).toEqual([
		['bad', 'failed', 'spawn failed'],
		['good', 'connected', undefined],
	]);
	expect(s.tools().map((t) => t.name)).toEqual(['mcp__good__sum']);
	await s.stop();
});

test('session: disabled servers are listed and not connected', async () => {
	write(files.user, {
		mcpServers: { off: { command: 'x', enabled: false } },
	});

	const s = new McpSession({
		cwd: dir,
		files,
		env: {},
		create_transport: () => {
			throw new Error('must not connect');
		},
	});

	await s.start();
	expect(s.status()).toEqual([
		{
			name: 'off',
			source: 'user',
			state: 'disabled',
			tools: 0,
			exposure: 'codemode',
		},
	]);
	expect(s.tools()).toEqual([]);
});

test.each(['restart', 'reconnect'] as const)(
	'session: stopping during a %s cannot bring tools back',
	async (action) => {
		let connections = 0;

		const s = session({
			local: () => {
				connections++;

				return fake_server([sum_tool], () => ({ content: [] }));
			},
		});

		let offered: string[] = [];
		s.listen(() => {
			offered = s.tools().map((tool) => tool.name);
		});
		await s.start();
		expect(offered).toEqual(['mcp__local__sum']);

		const pending =
			action === 'restart' ? s.restart() : s.reconnect('local');

		expect(offered).toEqual([]);
		await Promise.all([pending, s.stop()]);
		expect(s.tools()).toEqual([]);
		expect(connections).toBe(1);
	},
);

test('session: a restart after trust connects the project servers', async () => {
	write(files.user, { mcpServers: { u: { command: 'x' } } });
	write(files.project, { mcpServers: { p: { command: 'y' } } });
	let trusted = false;

	const s = new McpSession({
		cwd: dir,
		files,
		env: {},
		trusted: () => trusted,
		create_transport: () =>
			fake_server([sum_tool], () => ({ content: [] })),
	});

	await s.start();
	expect(s.untrusted).toEqual(['p']);
	expect(s.tools().map((t) => t.name)).toEqual(['mcp__u__sum']);

	trusted = true;
	await s.trust_changed();
	expect(s.untrusted).toEqual([]);
	expect(s.tools().map((t) => t.name)).toEqual([
		'mcp__u__sum',
		'mcp__p__sum',
	]);
	await s.stop();
});

test('revoking trust removes a project override on a user server', async () => {
	write(files.user, {
		mcpServers: { docs: { command: 'unused', exposure: 'hidden' } },
	});
	write(files.project, {
		mcpServers: { docs: { exposure: 'direct' } },
	});
	let trusted = true;

	const s = new McpSession({
		cwd: dir,
		files,
		trusted: () => trusted,
		create_transport: () =>
			fake_server([sum_tool], () => ({ content: [] })),
	});

	await s.start();
	expect(s.tools().map((tool) => tool.name)).toEqual([
		'mcp__docs__sum',
	]);
	trusted = false;
	await s.trust_changed();
	expect(s.untrusted).toEqual(['docs']);
	expect(s.tools()).toEqual([]);
	await s.stop();
});

test('session: exposure and direct tool labels survive reconnect', async () => {
	const tool = (name: string) => ({ name, inputSchema: {} });
	const text = '{ "count": 2 }';

	const s = session({
		gh: () =>
			fake_server(
				[
					tool('search_repository_code'),
					tool('search_repository_issues'),
					tool('get_issue'),
					tool('delete_repo'),
				],
				() => ({ content: [{ type: 'text', text }] }),
			),
	});

	write(files.user, {
		mcpServers: {
			gh: {
				command: 'unused',
				description: 'GitHub issues and code.\nMore.',
				exposure: 'codemode',
				toolExposure: {
					search_repository_code: 'direct',
					search_repository_issues: 'direct',
					'delete_*': 'hidden',
				},
			},
		},
	});
	await s.start();

	const group = {
		name: 'mcp__gh',
		summary: 'GitHub issues and code.',
	};

	const check_tools = () => {
		const tools = s.tools();
		expect(tools).toMatchObject([
			{
				name: 'mcp__gh__search_repository_code',
				codemode: 'also',
				group,
				label: 'gh__search_repository_code',
				expandable: true,
			},
			{
				name: 'mcp__gh__search_repository_issues',
				codemode: 'also',
				group,
				label: 'gh__search_repository_issues',
				expandable: true,
			},
			{ name: 'mcp__gh__get_issue', codemode: 'only', group },
		]);
		expect(tools[2].label).toBeUndefined();
		expect(tools[2].expandable).toBeUndefined();
	};

	check_tools();
	const [search] = s.tools();
	const result = await search.run({}, new AbortController().signal);
	expect(result).toEqual({ text });
	expect(s.status()[0]).toMatchObject({
		tools: 3,
		exposure: 'codemode',
	});
	await s.reconnect('gh');
	check_tools();
	await s.stop();
});

test('session: a direct server says what it is for once, from its description or its instructions, and a server with neither says nothing', async () => {
	const tool = (name: string) => ({ name, inputSchema: {} });
	const none = () => ({ content: [] });

	const s = session({
		told: () =>
			fake_server([tool('a'), tool('b')], none, 'Sends mail.\nMore.'),
		silent: () => fake_server([tool('a')], none),
		later: () => fake_server([tool('a')], none, 'Ignored.'),
		moved: () => fake_server([tool('a')], none, 'Runs jobs.'),
	});

	write(files.user, {
		mcpServers: {
			told: { command: 'unused', exposure: 'direct' },
			silent: { command: 'unused', exposure: 'direct' },
			later: {
				command: 'unused',
				exposure: 'direct',
				description: 'Own words.',
			},
			moved: { command: 'unused', exposure: 'codemode' },
		},
	});
	await s.start();

	expect(
		s
			.tools()
			.map(({ name, codemode, group }) => [
				name,
				codemode,
				group?.summary,
			]),
	).toEqual([
		['mcp__told__a', 'also', 'Sends mail.'],
		['mcp__told__b', 'also', 'Sends mail.'],
		['mcp__silent__a', 'also', ''],
		['mcp__later__a', 'also', 'Own words.'],
		['mcp__moved__a', 'only', 'Runs jobs.'],
	]);
	await s.stop();
});

test('load: a trusted project entry may set exposure on a user server; an untrusted one may not', () => {
	write(files.user, {
		mcpServers: {
			a: { command: 'x', toolExposure: { t: 'hidden' } },
		},
	});
	write(files.project, {
		mcpServers: { a: { exposure: 'direct' } },
	});

	const trusted = load_mcp(files, dir, {}, true);

	expect(trusted.problems).toEqual([]);
	expect(trusted.servers[0]).toMatchObject({
		kind: 'stdio',
		command: 'x',
		exposures: {
			exposure: 'direct',
			tool_exposure: { t: 'hidden' },
		},
	});

	const untrusted = load_mcp(files, dir, {}, false);

	expect(untrusted.servers[0]?.exposures.exposure).toBe('codemode');
	expect(untrusted.untrusted).toEqual(['a']);
});

test('session: set_enabled turns a server off and on, saved in its mcp.json', async () => {
	const s = session({
		files: () => fake_server([sum_tool], () => ({ content: [] })),
	});

	let changes = 0;

	s.listen(() => changes++);
	await s.start();
	expect(changes).toBeGreaterThan(0);

	await s.set_enabled('files', false);
	expect(s.status()[0]!.state).toBe('disabled');
	expect(s.tools()).toEqual([]);
	expect(JSON.parse(readFileSync(files.user, 'utf8'))).toEqual({
		mcpServers: { files: { command: 'unused', enabled: false } },
	});
	expect(load_mcp(files, dir, {}).servers[0]!.enabled).toBe(false);

	await s.set_enabled('files', true);
	expect(s.status()[0]!.state).toBe('connected');
	await s.stop();
});

test('disable persists on the user server when its project replacement was skipped', async () => {
	const s = session({
		docs: () => fake_server([sum_tool], () => ({ content: [] })),
	});

	const project = { mcpServers: { docs: { command: 'project' } } };
	write(files.project, project);
	await s.start();
	expect(await s.set_enabled('docs', false)).toBe(files.user);
	await s.restart();
	expect(s.status()[0].state).toBe('disabled');
	expect(JSON.parse(readFileSync(files.project, 'utf8'))).toEqual(
		project,
	);
	await s.stop();
});

test('save: a project entry for the server is the one that changes', () => {
	write(files.user, {
		mcpServers: { docs: { url: 'https://x.test' } },
	});
	write(files.project, {
		other: 1,
		mcpServers: { docs: { enabled: false }, malformed: null },
	});

	const [server] = load_mcp(files, dir).servers;
	expect(save_mcp_enabled(files, server, true)).toBe(files.project);
	expect(JSON.parse(readFileSync(files.project, 'utf8'))).toEqual({
		other: 1,
		mcpServers: { docs: { enabled: true }, malformed: null },
	});
	expect(JSON.parse(readFileSync(files.user, 'utf8'))).toEqual({
		mcpServers: { docs: { url: 'https://x.test' } },
	});
	rmSync(files.project);
	expect(() => save_mcp_enabled(files, server, false)).toThrow(
		/No usable entry/,
	);
	expect(load_mcp(files, dir).servers[0].enabled).toBe(true);
});

test('save: keeps the indentation; turning a full entry back on drops enabled', () => {
	writeFileSync(
		files.user,
		JSON.stringify(
			{ mcpServers: { docs: { command: 'srv' } } },
			null,
			'\t',
		),
	);

	const [server] = load_mcp(files, dir).servers;
	save_mcp_enabled(files, server, false);
	expect(readFileSync(files.user, 'utf8')).toBe(
		'{\n\t"mcpServers": {\n\t\t"docs": {\n\t\t\t"command": "srv",\n\t\t\t"enabled": false\n\t\t}\n\t}\n}\n',
	);
	save_mcp_enabled(files, server, true);
	expect(JSON.parse(readFileSync(files.user, 'utf8'))).toEqual({
		mcpServers: { docs: { command: 'srv' } },
	});
});
