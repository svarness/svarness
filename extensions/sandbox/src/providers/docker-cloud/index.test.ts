import * as v from 'valibot';
import { expect, test } from 'vite-plus/test';
import type { SandboxNetwork } from '../../contracts.ts';
import {
	read_sandbox_file,
	write_sandbox_file,
} from '../../transfer.ts';
import type { Fetch } from './api.ts';
import { create_docker_cloud_provider } from './index.ts';

const secret = 'dckr_pat_SECRET';
const key = `someone:${secret}`;
const endpoint = 'https://box.docker.test';

type Wire =
	| string
	| number
	| boolean
	| null
	| undefined
	| Wire[]
	| { [key: string]: Wire };

const request_schema = v.looseObject({
	cmd: v.optional(v.array(v.string()), []),
	displayName: v.optional(v.string(), ''),
	labels: v.optional(v.record(v.string(), v.string()), {}),
	identifier: v.optional(v.string()),
	secret: v.optional(v.string()),
});

type Request = v.InferOutput<typeof request_schema>;

const json = (status: number, body: Wire, etag?: string) =>
	new Response(body === undefined ? null : JSON.stringify(body), {
		status,
		headers: etag ? { etag } : {},
	});

const jwt = (seconds: number) =>
	`h.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + seconds })).toString('base64url')}.s`;

const base64 = (text: string) => Buffer.from(text).toString('base64');

type Stored = {
	name: string;
	body: Request;
	status: string;
};

type Command = {
	stdout?: string;
	stderr?: string;
	exit_code?: number;
};

function fake_docker(
	options: {
		token_seconds?: number;
		respond?: (command: string) => Command;
		hold?: boolean;
	} = {},
) {
	const stored = new Map<string, Stored>();
	const calls: { method: string; url: string; auth?: string }[] = [];
	const files = new Map<string, Buffer>();
	const commands: string[] = [];
	const argvs: string[][] = [];
	const killed: string[] = [];
	const state = { sign_ins: 0, credentials: 0, refuse_next: false };
	let next = 1;

	const view = (item: Stored) => ({
		name: item.name,
		displayName: item.body.displayName,
		core: {
			status: item.status,
			labels: item.body.labels,
			endpoint: { uri: endpoint },
		},
	});

	const routes = async (method: string, url: URL, body: Request) => {
		const path = url.pathname.replace('/sandboxes/v1/', '');

		if (url.origin === endpoint) {
			if (path === '/v1/processes/exec' && method === 'POST') {
				const { cmd } = body;

				if (cmd[0] === 'sh' && cmd[2]?.includes('base64 -d')) {
					const [target = '', mode, ...chunks] = cmd.slice(4);

					const bytes = Buffer.concat(
						chunks.map((chunk) => Buffer.from(chunk, 'base64')),
					);

					files.set(
						target,
						mode === 'w'
							? bytes
							: Buffer.concat([
									files.get(target) ?? Buffer.alloc(0),
									bytes,
								]),
					);
				} else commands.push(cmd.join(' '));

				return json(200, {});
			}

			if (path === '/v1/processes' && method === 'POST') {
				argvs.push(body.cmd);
				const sh_index = body.cmd.indexOf('sh');
				commands.push(
					(sh_index >= 0 ? body.cmd[sh_index + 4] : undefined) ?? '',
				);

				return json(200, { name: `processes/p${commands.length}` });
			}

			const output = path.match(/^\/v1\/(processes\/p\d+)\/output$/);

			if (output) {
				const index = Number(output[1]?.slice(11)) - 1;
				const from = url.searchParams.get('resumeFrom');

				if (options.hold) return json(200, { nextResumeFrom: '0' });

				if (from === '0') {
					const reply =
						options.respond?.(commands[index] ?? '') ?? {};

					return json(200, {
						chunks: [
							{ stream: 'stdout', data: base64(reply.stdout ?? '') },
							{ stream: 'stderr', data: base64(reply.stderr ?? '') },
						],
						nextResumeFrom: 1,
						...(reply.exit_code && {
							exited: { exitCode: reply.exit_code },
						}),
					});
				}

				return json(200, { nextResumeFrom: 2, exited: {} });
			}

			const signal = path.match(/^\/v1\/(processes\/p\d+)\/signal$/);

			if (signal?.[1]) {
				killed.push(signal[1]);

				return json(200, {});
			}

			if (path === '/v1/files/content') {
				const content = files.get(url.searchParams.get('path') ?? '');

				return content
					? new Response(new Uint8Array(content))
					: json(404, { message: 'no such file' });
			}

			return json(404, { message: `no route ${path}` });
		}

		if (url.pathname === '/sandboxes/v1/sandboxes') {
			if (method === 'POST') {
				const name = `sandboxes/${next++}`;
				const item = { name, body, status: 'running' };

				stored.set(name, item);

				return json(200, view(item));
			}

			const filter = url.searchParams.get('filter');

			return json(200, {
				sandboxes: [...stored.values()].flatMap((item) =>
					!filter ||
					filter === `display_name=${item.body.displayName}`
						? [view(item)]
						: [],
				),
			});
		}

		const [, uid, action] =
			url.pathname.match(
				/^\/sandboxes\/v1\/sandboxes\/(\d+)\/?(.*)$/,
			) ?? [];

		const item = stored.get(`sandboxes/${uid}`);

		if (!item) return json(404, { message: 'not found' });

		if (action === 'endpoint-credentials') {
			state.credentials++;

			return json(200, {
				token: `endpoint-${state.credentials}`,
				expireTime: new Date(Date.now() + 300_000).toISOString(),
			});
		}

		if (action === 'stop' || action === 'start') {
			item.status = action === 'stop' ? 'stopped' : 'running';

			return json(200, view(item));
		}

		if (method === 'DELETE') {
			stored.delete(item.name);

			return json(200, {});
		}

		return json(200, view(item), '"v1"');
	};

	const fetch: Fetch = async (address, init) => {
		const url = new URL(address);
		const auth = init.headers.authorization;

		calls.push({ method: init.method, url: address, auth });

		const body = v.parse(
			request_schema,
			JSON.parse(init.body ?? '{}'),
		);

		if (address === 'https://hub.docker.com/v2/auth/token') {
			state.sign_ins++;

			if (body.identifier !== 'someone' || body.secret !== secret)
				return json(401, { message: 'bad credentials' });

			return json(200, {
				access_token: jwt(options.token_seconds ?? 3600),
			});
		}

		if (state.refuse_next && url.origin !== endpoint) {
			state.refuse_next = false;

			return json(401, { message: 'expired' });
		}

		return routes(init.method, url, body);
	};

	return {
		fetch,
		stored,
		calls,
		files,
		commands,
		argvs,
		killed,
		state,
	};
}

const provider_for = (
	docker: ReturnType<typeof fake_docker>,
	extra: {
		session?: string;
		key?: string;
		image?: string;
		longest_life_ms?: number;
		network?: SandboxNetwork;
	} = {
		key,
		image: 'node:22-alpine',
	},
) =>
	create_docker_cloud_provider({
		folder: '/unused',
		fetch: docker.fetch,
		poll_ms: 1,
		...extra,
	});

test('open creates a labelled sandbox that stops after 24 hours', async () => {
	const docker = fake_docker();

	const provider = provider_for(docker, {
		key,
		image: 'node:22-alpine',
		session: 'session-1',
	});

	const sandbox = await provider.open('alice');

	expect(await provider_for(docker).list()).toEqual([
		{ name: 'alice', session: 'session-1' },
	]);
	expect(sandbox.root).toBe('/work');
	const [created] = [...docker.stored.values()];

	expect(created?.body).toEqual({
		cmd: [],
		displayName: 'svarness-alice',
		imageRef: 'node:22-alpine',
		resources: { cpus: 1, memoryMib: 2048 },
		labels: {
			'svarness.scope': 'svarness',
			'svarness.name': 'alice',
			'svarness.session': 'session-1',
		},
		features: { timeouts: { timeout: '86400s', onTimeout: 'stop' } },
	});
	expect(docker.commands).toEqual(['mkdir -p /work']);

	await provider.open('alice');
	expect(docker.stored.size).toBe(1);
});

test('image and longest life are options', async () => {
	const docker = fake_docker();

	await provider_for(docker, {
		key,
		image: 'node:22',
		longest_life_ms: 3_600_000,
	}).open('bob');

	const [created] = [...docker.stored.values()];

	expect(created?.body.imageRef).toBe('node:22');
	expect(created?.body.features).toEqual({
		timeouts: { timeout: '3600s', onTimeout: 'stop' },
	});
});

const created_with = async (network?: SandboxNetwork) => {
	const docker = fake_docker();

	await provider_for(docker, {
		key,
		image: 'node:22',
		network,
	}).open('net');

	return [...docker.stored.values()][0]?.body;
};

test("network open sends no policy, so Docker's default applies", async () => {
	expect(await created_with()).not.toHaveProperty('networkPolicies');
	expect(await created_with('open')).not.toHaveProperty(
		'networkPolicies',
	);
});

test('network none sends a denyAll policy with nothing allowed', async () => {
	expect((await created_with('none'))?.networkPolicies).toEqual([
		{ mode: 'denyAll' },
	]);
});

test('allowed sites are sent as allowNetworks of a denyAll policy', async () => {
	expect(
		(
			await created_with({
				allow: ['example.com', 'registry.npmjs.org'],
			})
		)?.networkPolicies,
	).toEqual([
		{
			mode: 'denyAll',
			allowNetworks: ['example.com', 'registry.npmjs.org'],
		},
	]);
});

test('sites are lowercased, trimmed and listed once', async () => {
	expect(
		(
			await created_with({
				allow: ['GitHub.com', ' github.com ', 'api.github.com'],
			})
		)?.networkPolicies,
	).toEqual([
		{
			mode: 'denyAll',
			allowNetworks: ['github.com', 'api.github.com'],
		},
	]);
});

test('an existing sandbox of the name is seen, so a spawn stops before reusing it', async () => {
	const docker = fake_docker();
	const provider = provider_for(docker, { key, image: 'node:22' });

	expect(await provider.exists('net')).toBe(false);
	await provider.open('net');
	expect(await provider.exists('net')).toBe(true);
});

test('an empty allowed sites list is none', async () => {
	expect(
		(await created_with({ allow: [] }))?.networkPolicies,
	).toEqual([{ mode: 'denyAll' }]);
});

test.each([
	'*.npmjs.org',
	'example.com:443',
	'https://example.com',
	'example.com/path',
	'10.0.0.0/8',
	'1.2.3.4',
	'localhost',
	'',
])(
	'a site Docker cannot keep (%s) fails the open and makes nothing',
	async (site) => {
		const docker = fake_docker();

		const refused = await provider_for(docker, {
			key,
			image: 'node:22',
			network: { allow: ['example.com', site] },
		})
			.open('net')
			.then(
				() => '',
				(cause: Error) => cause.message,
			);

		expect(refused).toContain(
			`Docker Cloud cannot keep Sandbox sites: "${site}" is not`,
		);
		expect(docker.stored.size).toBe(0);
	},
);

test('a create with no image is refused, and makes nothing', async () => {
	const docker = fake_docker();

	const refused = await provider_for(docker, { key })
		.open('bob')
		.then(
			() => '',
			(cause: Error) => cause.message,
		);

	expect(refused).toBe(
		'Docker Cloud needs an image: Sandbox images (F2).',
	);
	expect(docker.stored.size).toBe(0);
});

test('signs in once and renews a token about to expire', async () => {
	const docker = fake_docker();
	const provider = provider_for(docker);

	await provider.list();
	await provider.list();
	expect(docker.state.sign_ins).toBe(1);

	const short = fake_docker({ token_seconds: 30 });
	const renewing = provider_for(short);

	await renewing.list();
	await renewing.list();
	expect(short.state.sign_ins).toBe(2);
});

test('signs in again once when Docker refuses the API token', async () => {
	const docker = fake_docker();
	const provider = provider_for(docker);

	await provider.list();
	docker.state.refuse_next = true;
	expect(await provider.list()).toEqual([]);
	expect(docker.state.sign_ins).toBe(2);
});

test('the key goes only to the token exchange', async () => {
	const docker = fake_docker();
	const sandbox = await provider_for(docker).open('alice');

	await sandbox.shell('true');

	for (const call of docker.calls.slice(1))
		expect(JSON.stringify(call)).not.toContain(secret);
});

test('shell runs in root and returns the output and exit code', async () => {
	const docker = fake_docker({
		respond: (command) =>
			command === 'echo hi'
				? { stdout: 'hi\n', stderr: 'warn\n', exit_code: 3 }
				: {},
	});

	const sandbox = await provider_for(docker).open('alice');
	const seen: string[] = [];

	const result = await sandbox.shell('echo hi', {
		on_output: (text) => seen.push(text),
	});

	expect(result).toEqual({
		stdout: 'hi\n',
		stderr: 'warn\n',
		exit_code: 3,
		timed_out: false,
	});
	expect(seen).toEqual(['hi\nwarn\n']);

	const start = docker.calls.find((call) =>
		call.url.endsWith('/v1/processes'),
	);

	expect(start?.auth).toBe('Bearer endpoint-1');
	expect((await sandbox.shell('true')).exit_code).toBe(0);
});

test('a command past its timeout is killed', async () => {
	const docker = fake_docker({ hold: true });
	const sandbox = await provider_for(docker).open('alice');
	const result = await sandbox.shell('sleep 100', { timeout_ms: 20 });

	expect(result.timed_out).toBe(true);
	expect(result.exit_code).toBeNull();
	expect(docker.killed).toEqual(['processes/p2']);
});

test('upload writes and download reads through the transfer helpers', async () => {
	const docker = fake_docker({
		respond: (command) =>
			command.includes('[ -f "$p" ]')
				? { stdout: '/work/big.bin\n' }
				: {},
	});

	const sandbox = await provider_for(docker).open('alice');
	const content = new Uint8Array(1_000_000).map((_, i) => i % 251);

	await write_sandbox_file(sandbox, '/work/big.bin', content);
	const part = docker.files.get('/work/big.bin.part');

	expect(part?.equals(Buffer.from(content))).toBe(true);
	docker.files.set('/work/big.bin', Buffer.from(content));

	const read = await read_sandbox_file(sandbox, 'big.bin', 2_000_000);

	expect(read.equals(Buffer.from(content))).toBe(true);

	const file = await sandbox.read_file('big.bin', 2_000_000);

	expect(file.path).toBe('/work/big.bin');
	expect(Buffer.from(file.content).equals(Buffer.from(content))).toBe(
		true,
	);
});

test('upload replaces what was there', async () => {
	const docker = fake_docker();
	const sandbox = await provider_for(docker).open('alice');

	await sandbox.upload?.(
		'/work/a.txt',
		new TextEncoder().encode('long text'),
	);
	await sandbox.upload?.(
		'/work/a.txt',
		new TextEncoder().encode('short'),
	);
	expect(docker.files.get('/work/a.txt')?.toString()).toBe('short');
});

test('stop stops it, and the next command starts it again', async () => {
	const docker = fake_docker();
	const sandbox = await provider_for(docker).open('alice');
	const [item] = [...docker.stored.values()];

	await sandbox.stop();
	expect(item?.status).toBe('stopped');

	await sandbox.shell('true');
	expect(item?.status).toBe('running');
});

test('list names only svarness sandboxes; remove and destroy delete', async () => {
	const docker = fake_docker();
	const provider = provider_for(docker);

	await provider.open('alice');
	const bob = await provider.open('bob');

	docker.stored.set('sandboxes/99', {
		name: 'sandboxes/99',
		body: { cmd: [], displayName: 'other', labels: {} },
		status: 'running',
	});

	expect(await provider.list()).toEqual([
		{ name: 'alice' },
		{ name: 'bob' },
	]);

	await provider.remove('alice');
	await provider.remove('alice');
	await bob.destroy();
	expect([...docker.stored.keys()]).toEqual(['sandboxes/99']);
});

test('errors never carry the key', async () => {
	const missing = fake_docker();

	const message = (work: Promise<{ name: string }[]>) =>
		work.then(
			() => '',
			(cause: Error) => `${cause.name}: ${cause.message}`,
		);

	expect(await message(provider_for(missing, {}).list())).toContain(
		'Docker Cloud Sandboxes need a key',
	);

	const wrong = fake_docker();

	const refused = provider_for(wrong, {
		key: 'someone:dckr_pat_WRONG',
	});

	expect(await message(refused.list())).toBe(
		'DockerCloudError: Docker refused the Docker ID and access token.',
	);

	const quoting = fake_docker();
	const original = quoting.fetch;

	quoting.fetch = async (address, init) =>
		address.includes('/v1/sandboxes?')
			? json(400, { message: `bad token ${secret}` })
			: original(address, init);

	const quoted = await message(provider_for(quoting).list());

	expect(quoted).toContain('Sandbox list failed: bad token');
	expect(quoted).not.toContain(secret);
});

test('shell forwards env safely and scrubs env values from start errors', async () => {
	const docker = fake_docker();
	const sandbox = await provider_for(docker).open('alice');
	const token = 'env-secret-value-123';

	await sandbox.shell('echo ok', { env: { API_TOKEN: token } });
	expect(docker.argvs[0]?.slice(0, 3)).toEqual([
		'env',
		`API_TOKEN=${token}`,
		'sh',
	]);

	await expect(
		sandbox.shell('echo ok', { env: { 'BAD=KEY': 'x' } }),
	).rejects.toThrow('Invalid environment variable name');

	const leaking = fake_docker();
	const original = leaking.fetch;

	leaking.fetch = async (address, init) =>
		address.endsWith('/v1/processes')
			? json(400, { message: `bad env ${token}` })
			: original(address, init);

	const sandbox2 = await provider_for(leaking).open('alice');

	const err = await sandbox2
		.shell('echo ok', { env: { API_TOKEN: token } })
		.then(
			() => '',
			(cause: Error) => cause.message,
		);

	expect(err).toContain('[redacted]');
	expect(err).not.toContain(token);
});
