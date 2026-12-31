import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as v from 'valibot';
import { afterEach, beforeEach, expect, test } from 'vite-plus/test';
import {
	read_sandbox_file,
	write_sandbox_file,
} from '../../transfer.ts';
import type { DaytonaFetch } from './api.ts';
import {
	create_daytona_provider,
	type DaytonaProviderOptions,
} from './index.ts';

const api_key = 'dtn_secret_key';
const api_url = 'https://api.daytona.test';
const toolbox = 'https://proxy.test/toolbox';

type Remote = {
	id: string;
	name: string;
	status: string;
	labels: Record<string, string>;
	toolbox_proxy_url: string;
	error: string | null;
	last_error: string | null;
};

type ProcRecord = {
	id: string;
	state: string;
	exitCode: number | null;
	reason: string | null;
	frames: { cursor: string; channel: string; data: string }[];
};

const labels_schema = v.record(v.string(), v.string());

const process_request_schema = v.object({
	kind: v.optional(v.string()),
	shellCommand: v.string(),
	cwd: v.optional(v.string()),
	env: v.optional(v.record(v.string(), v.string())),
	stdin: v.optional(v.string()),
	keepLogs: v.optional(v.string()),
	timeoutMs: v.optional(v.number()),
});

const exit_action_request_schema = v.object({
	pid: v.number(),
	action: v.string(),
});

const create_request_schema = v.looseObject({
	name: v.string(),
	labels: labels_schema,
});

type Created = v.InferOutput<typeof create_request_schema>;

let home: string;

beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), 'svarness-daytona-'));
});

afterEach(async () => {
	await rm(home, { recursive: true, force: true });
});

function fake_daytona() {
	const remotes = new Map<string, Remote>();
	const valid_tokens = new Map<string, Set<string>>();
	const processes = new Map<string, ProcRecord>();
	const created: Created[] = [];
	const exit_actions: { id: string; pid: number; action: string }[] =
		[];
	const calls: string[] = [];
	let next = 1;
	let next_proc = 1;
	let next_token = 1;
	let frozen: Remote[] | undefined;
	let search_enabled = true;

	const mint_token = (sandbox_id: string) => {
		const token = `sbx_tok_${sandbox_id}_${next_token++}`;
		const set = valid_tokens.get(sandbox_id) ?? new Set<string>();

		set.add(token);
		valid_tokens.set(sandbox_id, set);

		return {
			access_token: token,
			token_type: 'Bearer',
			expires_at: new Date(Date.now() + 3_600_000).toISOString(),
			operations: ['toolbox'],
		};
	};

	const by_name = (name: string) =>
		[...remotes.values()].find((remote) => remote.name === name);

	async function handle(request: Request) {
		const url = new URL(request.url);
		const path = url.pathname;

		calls.push(`${request.method} ${path}`);

		if (url.origin === new URL(toolbox).origin) {
			const match = /^\/toolbox\/([^/]+)(\/.*)$/.exec(path);
			const sandbox_id = match ? decodeURIComponent(match[1]) : '';
			const subpath = match ? match[2] : path;
			const auth = request.headers.get('Authorization') ?? '';
			const bearer = auth.startsWith('Bearer ') ? auth.slice(7) : '';

			if (!valid_tokens.get(sandbox_id)?.has(bearer))
				return Response.json(
					{
						code: 'UNAUTHORIZED',
						message: 'invalid sandbox token',
						source: 'DAYTONA_PROXY',
					},
					{ status: 401 },
				);

			if (subpath === '/processes' && request.method === 'POST') {
				const body = v.parse(
					process_request_schema,
					await request.json(),
				);

				const run = spawnSync('sh', ['-c', body.shellCommand], {
					cwd: body.cwd ?? home,
					env: { PATH: process.env.PATH, HOME: home, ...body.env },
					encoding: 'utf8',
				});

				const frames: ProcRecord['frames'] = [];
				let cursor = 1;

				if (run.stdout)
					frames.push({
						cursor: String(cursor++),
						channel: 'stdout',
						data: run.stdout,
					});

				if (run.stderr)
					frames.push({
						cursor: String(cursor++),
						channel: 'stderr',
						data: run.stderr,
					});

				const id = `proc_${next_proc++}`;
				const record: ProcRecord = {
					id,
					state: 'terminal',
					exitCode: run.status ?? 1,
					reason: 'exited',
					frames,
				};

				processes.set(id, record);

				const inline_logs =
					url.searchParams.get('logs') === 'text'
						? {
								frames,
								nextCursor: frames.at(-1)?.cursor ?? '',
								truncatedHead: false,
								eof: true,
							}
						: null;

				return Response.json(
					{
						id,
						state: record.state,
						exitCode: record.exitCode,
						reason: record.reason,
						logs: inline_logs,
					},
					{ status: 201 },
				);
			}

			const proc_match =
				/^\/processes\/([^/]+)(?:\/(wait|logs))?$/.exec(subpath);

			if (proc_match) {
				const proc = processes.get(decodeURIComponent(proc_match[1]));
				const action = proc_match[2];

				if (!proc)
					return Response.json(
						{
							code: 'PROCESS_NOT_FOUND',
							message: 'process not found',
							source: 'DAYTONA_DAEMON',
						},
						{ status: 404 },
					);

				if (action === 'wait')
					return Response.json({
						exitCode: proc.exitCode,
						reason: proc.reason,
					});

				if (action === 'logs')
					return Response.json({
						frames: proc.frames,
						nextCursor: proc.frames.at(-1)?.cursor ?? '',
						truncatedHead: false,
						eof: true,
					});

				return Response.json({
					id: proc.id,
					state: proc.state,
					exitCode: proc.exitCode,
					reason: proc.reason,
				});
			}

			const file = url.searchParams.get('path') ?? '';

			if (subpath === '/files/upload' && request.method === 'POST') {
				const form = await request.formData();
				const part = form.get('file');

				if (!(part instanceof Blob))
					return Response.json(
						{
							code: 'BAD_REQUEST',
							message: 'missing file part',
							source: 'DAYTONA_DAEMON',
						},
						{ status: 400 },
					);

				await writeFile(
					file,
					new Uint8Array(await part.arrayBuffer()),
				);

				return new Response(null, { status: 200 });
			}

			if (subpath === '/files/download' && request.method === 'GET')
				return new Response(await readFile(file), {
					headers: { 'Content-Type': 'application/octet-stream' },
				});
		}

		if (request.headers.get('Authorization') !== `Bearer ${api_key}`)
			return Response.json(
				{
					code: 'UNAUTHORIZED',
					message: 'Unauthorized',
					source: 'DAYTONA_API',
				},
				{ status: 401 },
			);

		if (path === '/sandboxes' && request.method === 'POST') {
			const body = v.parse(
				create_request_schema,
				await request.json(),
			);

			created.push(body);

			if (by_name(body.name))
				return Response.json(
					{
						code: 'CONFLICT',
						message: 'exists',
						source: 'DAYTONA_API',
					},
					{ status: 409 },
				);

			const id = `sbx_${next++}`;

			const remote: Remote = {
				id,
				name: body.name,
				status: 'pending',
				labels: body.labels,
				toolbox_proxy_url: toolbox,
				error: null,
				last_error: null,
			};

			remotes.set(id, remote);

			const minted = mint_token(id);

			return Response.json(
				{
					...remote,
					access_token: minted.access_token,
					access_token_expires_at: minted.expires_at,
					wait_cap_seconds: 3,
				},
				{ status: 202 },
			);
		}

		if (path === '/sandboxes/search' && request.method === 'GET') {
			if (!search_enabled)
				return Response.json(
					{
						code: 'SEARCH_NOT_CONFIGURED',
						message: 'search is not configured',
						source: 'DAYTONA_API',
					},
					{ status: 501 },
				);

			const raw_labels = url.searchParams.get('labels');
			const wanted = raw_labels
				? v.parse(labels_schema, JSON.parse(raw_labels))
				: {};

			const items = (frozen ?? [...remotes.values()]).filter(
				(remote) =>
					Object.entries(wanted).every(
						([k, val]) => remote.labels[k] === val,
					),
			);

			const cursor = url.searchParams.get('cursor');

			return Response.json(
				cursor
					? {
							sandboxes: items.slice(1),
							next_cursor: null,
							total: items.length,
							total_relation: 'eq',
						}
					: {
							sandboxes: items.slice(0, 1),
							next_cursor: items.length > 1 ? 'next' : null,
							total: items.length,
							total_relation: 'eq',
						},
			);
		}

		if (path === '/sandboxes' && request.method === 'GET') {
			const items = frozen ?? [...remotes.values()];
			const cursor = url.searchParams.get('cursor');

			return Response.json(
				cursor
					? { sandboxes: items.slice(1), next_cursor: null }
					: {
							sandboxes: items.slice(0, 1),
							next_cursor: items.length > 1 ? 'next' : null,
						},
			);
		}

		const parts = path
			.replace(/^\/sandboxes/, '')
			.split('/')
			.filter(Boolean);

		const [target = '', action] = parts.map(decodeURIComponent);
		const remote = remotes.get(target);

		if (!remote)
			return Response.json(
				{
					code: 'NOT_FOUND',
					message: `Sandbox ${target} not found`,
					source: 'DAYTONA_API',
				},
				{ status: 404 },
			);

		if (action === 'access-token' && request.method === 'POST')
			return Response.json(mint_token(remote.id), { status: 201 });

		if (
			action === 'process-exit-action' &&
			request.method === 'POST'
		) {
			const body = v.parse(
				exit_action_request_schema,
				await request.json(),
			);

			exit_actions.push({ id: remote.id, ...body });

			return Response.json(
				{
					id: 'pea_1',
					pid: body.pid,
					action: body.action,
					delay_seconds: 0,
					status: 'armed',
				},
				{ status: 201 },
			);
		}

		if (request.method === 'DELETE') {
			remotes.delete(remote.id);

			return Response.json(
				{ id: remote.id, status: 'deleting' },
				{ status: 202 },
			);
		}

		if (action === 'stop') {
			remote.status = 'stopped';

			return Response.json(
				{ id: remote.id, status: 'stopping' },
				{ status: 202 },
			);
		}

		if (action === 'start' || action === 'resume') {
			remote.status = 'booting';

			return Response.json(
				{ id: remote.id, status: 'assigned' },
				{ status: 202 },
			);
		}

		if (remote.status !== 'stopped' && remote.status !== 'paused')
			remote.status = 'running';

		return Response.json(remote);
	}

	const send: DaytonaFetch = (url, init) =>
		handle(new Request(url, init));

	return {
		remotes,
		valid_tokens,
		created,
		exit_actions,
		calls,
		fetch: send,
		freeze: () => {
			frozen = [...remotes.values()];
		},
		disable_search: () => {
			search_enabled = false;
		},
	};
}

const failure = (work: Promise<unknown>) =>
	work.then(
		() => '',
		(cause: unknown) => (cause instanceof Error ? cause.message : ''),
	);

function provider_for(
	daytona: ReturnType<typeof fake_daytona>,
	options: Partial<DaytonaProviderOptions> = {},
) {
	return create_daytona_provider({
		folder: home,
		key: api_key,
		api_url,
		fetch: daytona.fetch,
		poll_ms: 1,
		...options,
	});
}

test('open creates a persistent labelled sandbox with idle auto-stop and runs commands in its work folder', async () => {
	const daytona = fake_daytona();

	const provider = provider_for(daytona, {
		image: 'svarness-node',
		session: 'session-1',
		network: { allow: ['*.npmjs.org', 'github.com'] },
	});

	const sandbox = await provider.open('ada');

	expect(daytona.created[0]).toEqual({
		name: 'svarness-ada',
		image: 'svarness-node',
		labels: {
			'svarness.scope': 'svarness',
			'svarness.name': 'ada',
			'svarness.session': 'session-1',
		},
		persistent: true,
		lifecycle_policy: {
			idle_expiry_seconds: 900,
			on_idle_timeout: 'stop',
		},
		network_policy: {
			block_all: true,
			allow_domains: ['*.npmjs.org', 'github.com'],
		},
	});
	// Create returned an access_token directly, so no extra mint call was needed.
	expect(daytona.calls).not.toContain(
		'POST /sandboxes/sbx_1/access-token',
	);
	expect(await provider_for(daytona).list()).toEqual([
		{ name: 'ada', session: 'session-1' },
	]);
	expect(sandbox.root).toBe(join(home, 'work'));

	const result = await sandbox.shell(
		`echo "it's out"; echo err >&2; exit 3`,
	);

	expect(result).toEqual({
		stdout: "it's out\n",
		stderr: 'err\n',
		exit_code: 3,
		timed_out: false,
	});
	expect((await sandbox.shell('pwd')).stdout.trim()).toBe(
		sandbox.root,
	);
});

test('network none blocks everything; auto-stop minutes configures lifecycle_policy', async () => {
	const daytona = fake_daytona();

	await provider_for(daytona, {
		network: 'none',
		auto_stop_minutes: 60,
	}).open('ada');

	expect(daytona.created[0]).toMatchObject({
		persistent: true,
		network_policy: { block_all: true },
		lifecycle_policy: {
			idle_expiry_seconds: 3600,
			on_idle_timeout: 'stop',
		},
	});

	await provider_for(daytona, { auto_stop_minutes: 0 }).open('grace');

	expect(daytona.created[1]).toMatchObject({
		lifecycle_policy: { idle_expiry_seconds: -1 },
	});
});

test('open starts a stopped sandbox and resumes a paused sandbox, minting a fresh toolbox token', async () => {
	const daytona = fake_daytona();
	const provider = provider_for(daytona);
	const first = await provider.open('ada');

	await first.stop();
	expect([...daytona.remotes.values()][0]?.status).toBe('stopped');

	await provider_for(daytona).open('ada');
	expect(daytona.created).toHaveLength(1);
	expect(daytona.calls).toContain('POST /sandboxes/sbx_1/start');
	expect(daytona.calls).toContain(
		'POST /sandboxes/sbx_1/access-token',
	);
	expect([...daytona.remotes.values()][0]?.status).toBe('running');

	daytona.remotes.get('sbx_1')!.status = 'paused';
	await provider_for(daytona).open('ada');
	expect(daytona.calls).toContain('POST /sandboxes/sbx_1/resume');
	expect([...daytona.remotes.values()][0]?.status).toBe('running');
});

test('toolbox re-mints an access token once on 401 and retries transparently', async () => {
	const daytona = fake_daytona();
	const sandbox = await provider_for(daytona).open('ada');

	// Revoke the initial create token to simulate expiry mid-session.
	daytona.valid_tokens.get('sbx_1')?.clear();

	const result = await sandbox.shell('echo recovered');

	expect(result).toEqual({
		stdout: 'recovered\n',
		stderr: '',
		exit_code: 0,
		timed_out: false,
	});
	expect(daytona.calls).toContain(
		'POST /sandboxes/sbx_1/access-token',
	);
});

test('upload and download move bytes through the v2 toolbox endpoints', async () => {
	const daytona = fake_daytona();
	const sandbox = await provider_for(daytona).open('ada');
	const content = new Uint8Array(200 * 1024).map((_, i) => i % 251);
	const path = `${sandbox.root}/big.bin`;

	await write_sandbox_file(sandbox, path, content);
	expect(daytona.calls).toContain('POST /toolbox/sbx_1/files/upload');
	expect(new Uint8Array(await readFile(path))).toEqual(content);

	const back = await read_sandbox_file(
		sandbox,
		'big.bin',
		1024 * 1024,
	);

	expect(daytona.calls).toContain(
		'GET /toolbox/sbx_1/files/download',
	);
	expect(new Uint8Array(back)).toEqual(content);

	const read = await sandbox.read_file('big.bin', 1024 * 1024);

	expect(read.content).toEqual(content);
});

test('list follows pages, falls back to /sandboxes on 501, and remove deletes by ID', async () => {
	const daytona = fake_daytona();
	const provider = provider_for(daytona);

	await provider.open('ada');
	await provider.open('grace');
	daytona.remotes.set('other', {
		id: 'other',
		name: 'not-ours',
		status: 'running',
		labels: {},
		toolbox_proxy_url: toolbox,
		error: null,
		last_error: null,
	});

	expect(await provider.list()).toEqual([
		{ name: 'ada' },
		{ name: 'grace' },
	]);

	await provider.remove('ada');
	await provider.remove('ada');
	expect(await provider.list()).toEqual([{ name: 'grace' }]);

	daytona.disable_search();
	expect(await provider_for(daytona).list()).toEqual([
		{ name: 'grace' },
	]);

	const grace = await provider.open('grace');

	await grace.destroy();
	expect([...daytona.remotes.keys()]).toEqual(['other']);
});

test('read-your-writes by ID keeps exists working while search lags behind a create', async () => {
	const daytona = fake_daytona();

	daytona.freeze();

	const provider = provider_for(daytona);

	await provider.open('ada');

	expect(await provider.list()).toEqual([]);
	expect(await provider.exists('ada')).toBe(true);
	expect(await provider.exists('grace')).toBe(false);
});

test('a search that lags behind a delete no longer lists or finds the sandbox', async () => {
	const daytona = fake_daytona();
	const provider = provider_for(daytona);
	const ada = await provider.open('ada');

	await provider.open('grace');
	daytona.freeze();
	await ada.destroy();
	await provider.remove('grace');

	const fresh = provider_for(daytona);

	expect(await fresh.list()).toEqual([]);
	expect(await fresh.exists('ada')).toBe(false);
	expect(await fresh.exists('grace')).toBe(false);
});

test.each([500, 429])(
	'a by-id read that fails with %i keeps the listed sandbox and does not fail the list',
	async (status) => {
		const daytona = fake_daytona();
		const provider = provider_for(daytona);

		await provider.open('ada');
		await provider.open('grace');

		const failing: DaytonaFetch = (url, init) =>
			url.pathname === '/sandboxes/sbx_1' && init.method === 'GET'
				? Promise.resolve(
						Response.json(
							{ code: 'ERROR', message: 'no', source: 'DAYTONA_API' },
							{ status },
						),
					)
				: daytona.fetch(url, init);

		expect(
			await provider_for(daytona, { fetch: failing }).list(),
		).toEqual([{ name: 'ada' }, { name: 'grace' }]);
	},
);

test('a sandbox another window deleted is not listed while search lags', async () => {
	const daytona = fake_daytona();

	await provider_for(daytona).open('ada');
	daytona.freeze();
	daytona.remotes.clear();

	expect(await provider_for(daytona).list()).toEqual([]);
});

test('without a key every call says so and nothing is sent', async () => {
	const daytona = fake_daytona();
	const provider = provider_for(daytona, { key: undefined });

	for (const call of [
		provider.open('ada'),
		provider.list(),
		provider.remove('ada'),
	])
		expect(await failure(call)).toContain('Daytona needs an API key');

	expect(daytona.calls).toEqual([]);
});

test('errors never carry the API key', async () => {
	const daytona = fake_daytona();

	const echoing: DaytonaFetch = async () =>
		Response.json(
			{
				code: 'BAD_REQUEST',
				message: `bad key ${api_key}`,
				source: 'DAYTONA_API',
			},
			{ status: 400 },
		);

	const refused = provider_for(daytona, { key: 'wrong' });

	expect(await failure(refused.list())).toContain(
		'the API key was refused',
	);

	const message = await failure(
		provider_for(daytona, { fetch: echoing }).list(),
	);

	expect(message).toContain('(400)');
	expect(message).not.toContain(api_key);
});

test('a long-running process waits and paginates logs across multiple pages', async () => {
	const daytona = fake_daytona();
	let post_count = 0;
	let wait_count = 0;

	const paged_fetch: DaytonaFetch = (url, init) => {
		if (
			url.pathname.endsWith('/processes') &&
			init.method === 'POST' &&
			++post_count > 1
		)
			return Promise.resolve(
				Response.json(
					{ id: 'proc_long', state: 'running', logs: null },
					{ status: 201 },
				),
			);

		if (url.pathname.endsWith('/processes/proc_long/wait')) {
			wait_count++;

			return Promise.resolve(
				wait_count === 1
					? Response.json({ reason: 'timed_out' })
					: Response.json({ reason: 'exited', exitCode: 0 }),
			);
		}

		if (url.pathname.endsWith('/processes/proc_long'))
			return Promise.resolve(
				Response.json({ id: 'proc_long', state: 'running' }),
			);

		if (url.pathname.endsWith('/processes/proc_long/logs')) {
			const cursor = url.searchParams.get('cursor');

			return Promise.resolve(
				cursor === 'c1'
					? Response.json({
							frames: [
								{ cursor: 'c2', channel: 'stdout', data: 'part2\n' },
								{ cursor: 'c3', channel: 'stderr', data: 'warn\n' },
							],
							nextCursor: 'c3',
							truncatedHead: false,
							eof: true,
						})
					: Response.json({
							frames: [
								{ cursor: 'c1', channel: 'stdout', data: 'part1\n' },
							],
							nextCursor: 'c1',
							truncatedHead: false,
							eof: false,
						}),
			);
		}

		return daytona.fetch(url, init);
	};

	const sandbox = await provider_for(daytona, {
		fetch: paged_fetch,
	}).open('ada');

	const seen: string[] = [];

	const result = await sandbox.shell('long-cmd', {
		on_output: (text) => seen.push(text),
	});

	expect(result).toEqual({
		stdout: 'part1\npart2\n',
		stderr: 'warn\n',
		exit_code: 0,
		timed_out: false,
	});
	expect(seen).toEqual(['part1\npart2\nwarn\n']);
});

test('a command Daytona ends at its timeout is timed out, not failed', async () => {
	const daytona = fake_daytona();

	let executes = 0;

	const timed_out_fetch: DaytonaFetch = (url, init) => {
		if (
			url.pathname.endsWith('/processes') &&
			init.method === 'POST' &&
			++executes > 1
		)
			return Promise.resolve(
				Response.json(
					{
						id: 'proc_timeout',
						state: 'terminal',
						reason: 'timed_out',
						logs: {
							frames: [
								{ cursor: '1', channel: 'stdout', data: 'partial\n' },
							],
							nextCursor: '1',
							truncatedHead: false,
							eof: true,
						},
					},
					{ status: 201 },
				),
			);

		return daytona.fetch(url, init);
	};

	const sandbox = await provider_for(daytona, {
		fetch: timed_out_fetch,
	}).open('ada');

	const result = await sandbox.shell('sleep 10', {
		timeout_ms: 1000,
	});

	expect(result).toEqual({
		stdout: 'partial\n',
		stderr: '',
		exit_code: null,
		timed_out: true,
	});
});

test('a 408 timeout from POST /processes is timed out, not failed', async () => {
	const daytona = fake_daytona();

	let executes = 0;

	const timed_out_fetch: DaytonaFetch = (url, init) =>
		url.pathname.endsWith('/processes') &&
		init.method === 'POST' &&
		++executes > 1
			? Promise.resolve(
					Response.json(
						{
							code: 'PROCESS_EXECUTION_TIMEOUT',
							message: 'command execution timeout',
							source: 'DAYTONA_DAEMON',
						},
						{ status: 408 },
					),
				)
			: daytona.fetch(url, init);

	const sandbox = await provider_for(daytona, {
		fetch: timed_out_fetch,
	}).open('ada');

	const result = await sandbox.shell('sleep 10', {
		timeout_ms: 1000,
	});

	expect(result).toEqual({
		stdout: '',
		stderr: '',
		exit_code: null,
		timed_out: true,
	});
});

test('secrets, process env (scrubbed on error), and auto_stop_on_exit use Daytona v2 endpoints', async () => {
	const daytona = fake_daytona();
	const env_secret = 'sk-super-secret-env-value';

	const sandbox = await provider_for(daytona, {
		secrets: ['GEMINI_API_KEY', 'NPM_TOKEN'],
	}).open('ada');

	expect(daytona.created[0]).toMatchObject({
		secrets: ['GEMINI_API_KEY', 'NPM_TOKEN'],
		persistent: true,
		lifecycle_policy: {
			idle_expiry_seconds: 900,
			on_idle_timeout: 'stop',
		},
	});

	const echoed = await sandbox.shell('printf "%s" "$MY_TOKEN"', {
		env: { MY_TOKEN: env_secret },
	});

	expect(echoed.stdout).toBe(env_secret);

	await sandbox.auto_stop_on_exit?.(4321);
	expect(daytona.exit_actions).toEqual([
		{ id: 'sbx_1', pid: 4321, action: 'stop' },
	]);
	expect(daytona.calls).toContain(
		'POST /sandboxes/sbx_1/process-exit-action',
	);

	// Env values are scrubbed if POST /processes fails and echoes them.
	const leaking: DaytonaFetch = (url, init) =>
		url.pathname.endsWith('/processes') &&
		init.method === 'POST' &&
		typeof init.body === 'string' &&
		init.body.includes(env_secret)
			? Promise.resolve(
					Response.json(
						{
							code: 'BAD_REQUEST',
							message: `rejected env ${env_secret}`,
							source: 'DAYTONA_DAEMON',
						},
						{ status: 400 },
					),
				)
			: daytona.fetch(url, init);

	const sandbox2 = await provider_for(daytona, {
		fetch: leaking,
	}).open('ada');

	const err = await failure(
		sandbox2.shell('echo hi', { env: { MY_TOKEN: env_secret } }),
	);

	expect(err).toContain('(400)');
	expect(err).toContain('[redacted]');
	expect(err).not.toContain(env_secret);
});
