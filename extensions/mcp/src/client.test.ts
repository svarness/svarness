import type { ExtensionJsonObject } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { McpConnection, type McpTransport } from './client.ts';
import type { Fields } from './fields.ts';
import { fake_server } from './test/server.ts';
import type { TransportHandlers } from './transport.ts';
import { STATELESS_PROTOCOL_VERSION } from './versions.ts';

const info = { name: 'test', version: '1' };
const echo = { name: 'echo', inputSchema: {} };

test('a resource-only server never receives tools/list', async () => {
	const methods: string[] = [];

	const client = new McpConnection({
		...info,
		transport: () =>
			fake_server({ resources: {} }, (method) => {
				methods.push(method);

				return { resources: [{ uri: 'docs://intro' }] };
			}),
	});

	try {
		expect(await client.start()).toMatchObject({
			resources: true,
			tools: [],
		});
		expect(await client.list_resources()).toEqual([
			{ uri: 'docs://intro', name: 'docs://intro' },
		]);
		expect(methods).toEqual(['resources/list']);
	} finally {
		await client.close();
	}
});

test('an invalid cached schema falls back to discovery without losing vendor fields', async () => {
	const tool = {
		...echo,
		inputSchema: { type: 'object', 'x-vendor': { mode: 'strict' } },
		_meta: { source: 'server' },
	};

	const client = new McpConnection({
		...info,
		transport: () =>
			fake_server({ tools: {} }, () => ({ tools: [tool] })),
	});

	try {
		const catalog = await client.start({
			tools: [{ ...echo, inputSchema: [] }],
			resources: false,
		});

		expect(catalog.tools).toEqual([tool]);
	} finally {
		await client.close();
	}
});

test('concurrent first use shares discovery and rejects a removed cached tool before dispatch', async () => {
	const calls: unknown[] = [];

	const transport = vi.fn(() =>
		fake_server(
			{ tools: {} },
			(method, params): ExtensionJsonObject => {
				if (method === 'tools/list')
					return params.cursor
						? { tools: [echo] }
						: { tools: [], nextCursor: 'next' };
				calls.push(params.name);

				return { structuredContent: [1, 2] };
			},
		),
	);

	const client = new McpConnection({ ...info, transport });

	try {
		await client.start({
			tools: [echo, { ...echo, name: 'old' }],
			resources: false,
		});
		expect(transport).not.toHaveBeenCalled();

		const answers = await Promise.allSettled(
			['echo', 'old', 'echo'].map((name) =>
				client.call_tool(name, {}),
			),
		);

		expect(answers).toMatchObject([
			{ status: 'fulfilled', value: { structuredContent: [1, 2] } },
			{ status: 'rejected' },
			{ status: 'fulfilled' },
		]);
		expect(transport).toHaveBeenCalledOnce();
		expect(calls).toEqual(['echo', 'echo']);
	} finally {
		await client.close();
	}
});

test('a change during a refresh causes a fresh list, not a stale publication', async () => {
	let count = 0;

	const server = fake_server({ tools: { listChanged: true } }, () => {
		count++;

		if (count === 2) server.changed();

		return { tools: [{ ...echo, name: `echo${count}` }] };
	});

	const published: string[] = [];

	const client = new McpConnection({
		...info,
		transport: () => server,
		on_catalog: ({ tools }) => published.push(tools[0]!.name),
	});

	try {
		await client.start();
		server.changed();
		await vi.waitFor(() =>
			expect(published).toEqual(['echo1', 'echo3']),
		);
	} finally {
		await client.close();
	}
});

test('aborting one call cancels only its request and late replies cannot satisfy the next call', async () => {
	let handlers: TransportHandlers;
	const first = Promise.withResolvers<unknown>();
	const cancelled: unknown[] = [];
	let pending: Fields | undefined;

	const reply = ({ id }: Fields, result: ExtensionJsonObject) =>
		handlers.message({ jsonrpc: '2.0', id, result });

	const transport: McpTransport = {
		async start(value) {
			handlers = value;
		},
		async close() {},
		async send(request) {
			const { method, id, params } = request;

			if (method === 'initialize')
				reply(request, {
					protocolVersion: '2025-06-18',
					capabilities: { tools: {} },
				});

			if (method === 'tools/list') reply(request, { tools: [echo] });

			if (method === 'notifications/cancelled')
				cancelled.push(params);

			if (method !== 'tools/call') return;

			if (!pending) {
				pending = request;
				first.resolve(id);

				return;
			}

			reply(pending, { structuredContent: 'stale' });
			reply(request, { structuredContent: 'fresh' });
		},
	};

	const client = new McpConnection({
		...info,
		transport: () => transport,
	});

	try {
		const ac = new AbortController();

		const result = client.call_tool(
			'echo',
			{},
			{ signal: ac.signal },
		);

		const request_id = await first.promise;
		ac.abort();
		await expect(result).rejects.toMatchObject({
			name: 'AbortError',
		});
		expect(cancelled).toEqual([{ requestId: request_id }]);
		expect(
			(await client.call_tool('echo', {})).structuredContent,
		).toBe('fresh');
	} finally {
		await client.close();
	}
});

test('stateless tool requests carry the requested roots into the continuation', async () => {
	const roots = [{ uri: 'file:///workspace' }];
	const requests: unknown[] = [];
	let handlers: TransportHandlers;

	const transport: McpTransport = {
		async start(value) {
			handlers = value;
		},
		async close() {},
		async send({ method, id, params }) {
			let result: ExtensionJsonObject;

			if (method === 'server/discover')
				result = {
					supportedVersions: [STATELESS_PROTOCOL_VERSION],
					capabilities: { tools: {} },
				};
			else if (method === 'tools/list') result = { tools: [echo] };
			else if (method === 'tools/call') {
				requests.push(params);
				result =
					requests.length === 1
						? {
								resultType: 'input_required',
								requestState: 'resume',
								inputRequests: {
									workspace: { method: 'roots/list' },
								},
							}
						: { structuredContent: 42 };
			} else throw new Error('Unexpected request: ' + String(method));
			handlers.message({ jsonrpc: '2.0', id, result });
		},
	};

	const client = new McpConnection({
		...info,
		roots,
		protocol: STATELESS_PROTOCOL_VERSION,
		transport: () => transport,
	});

	try {
		expect(
			(await client.call_tool('echo', { n: 42 })).structuredContent,
		).toBe(42);
		expect(requests).toMatchObject([
			{ name: 'echo' },
			{
				name: 'echo',
				arguments: { n: 42 },
				requestState: 'resume',
				inputResponses: { workspace: { roots } },
			},
		]);
	} finally {
		await client.close();
	}
});

test('a server rejecting initialize can negotiate stateless discovery', async () => {
	let handlers: TransportHandlers;
	const requests: unknown[] = [];

	const transport: McpTransport = {
		async start(value) {
			handlers = value;
		},
		async close() {},
		async send({ method, id, params }) {
			requests.push({ method, params });

			const body =
				method === 'initialize'
					? { error: { code: -32601, message: 'Method not found' } }
					: {
							result: {
								supportedVersions: [STATELESS_PROTOCOL_VERSION],
								capabilities: { resources: {} },
							},
						};

			handlers.message({ jsonrpc: '2.0', id, ...body });
		},
	};

	const client = new McpConnection({
		...info,
		transport: () => transport,
	});

	try {
		expect((await client.start()).resources).toBe(true);
		expect(requests).toMatchObject([
			{ method: 'initialize' },
			{
				method: 'server/discover',
				params: {
					_meta: {
						'io.modelcontextprotocol/protocolVersion':
							STATELESS_PROTOCOL_VERSION,
					},
				},
			},
		]);
	} finally {
		await client.close();
	}
});
