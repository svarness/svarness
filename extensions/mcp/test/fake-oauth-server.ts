import {
	createServer,
	type IncomingMessage,
	type Server,
	type ServerResponse,
} from 'node:http';
import type { ExtensionJson, ExtensionJsonObject } from 'svarness';

const fake_json = (
	res: ServerResponse,
	body: ExtensionJson,
	status = 200,
) =>
	res
		.writeHead(status, { 'content-type': 'application/json' })
		.end(JSON.stringify(body));

const fake_reply = (
	res: ServerResponse,
	status: number,
	headers: Record<string, string> = {},
	body?: string,
) => res.writeHead(status, headers).end(body);

async function read_body(req: IncomingMessage) {
	const chunks: Buffer[] = [];

	for await (const chunk of req) chunks.push(chunk);

	return Buffer.concat(chunks).toString('utf8');
}

const results = new Map<string, ExtensionJsonObject>([
	[
		'initialize',
		{
			protocolVersion: '2025-06-18',
			capabilities: { tools: {} },
			serverInfo: { name: 'fake', version: '1' },
		},
	],
	['tools/list', { tools: [{ name: 'echo', inputSchema: {} }] }],
]);

function rpc(
	res: ServerResponse,
	message: { id?: number; method: string },
) {
	if (message.id === undefined) return fake_reply(res, 202);

	return fake_json(res, {
		jsonrpc: '2.0',
		id: message.id,
		result: results.get(message.method) ?? {},
	});
}

async function listen_loopback(server: Server) {
	await new Promise<void>((resolve) =>
		server.listen(0, '127.0.0.1', resolve),
	);

	const address = server.address();

	if (!(address instanceof Object))
		throw new Error('No loopback port.');

	return `http://127.0.0.1:${address.port}`;
}

const close_server = (server: Server) =>
	new Promise<void>((resolve) => {
		server.close(() => resolve());
		server.closeAllConnections();
	});

type FakeOAuthServer = {
	url: string;
	stop(): Promise<void>;
};

export async function start_fake_oauth_server(): Promise<FakeOAuthServer> {
	const issued = new Set<string>();
	let codes = 0;
	let origin = '';

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const url = new URL(req.url ?? '/', origin);

		switch (url.pathname) {
			case '/mcp': {
				if (req.method !== 'POST') return fake_reply(res, 405);

				const token = req.headers.authorization?.replace(
					/^Bearer /,
					'',
				);

				if (!token || !issued.has(token))
					return fake_reply(res, 401, {
						'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
					});

				return rpc(res, JSON.parse(await read_body(req)));
			}

			case '/.well-known/oauth-protected-resource/mcp':
				return fake_json(res, {
					resource: `${origin}/mcp`,
					authorization_servers: [origin],
				});
			case '/.well-known/oauth-authorization-server':
				return fake_json(res, {
					issuer: origin,
					authorization_endpoint: `${origin}/authorize`,
					token_endpoint: `${origin}/token`,
					registration_endpoint: `${origin}/register`,
					response_types_supported: ['code'],
					code_challenge_methods_supported: ['S256'],
					token_endpoint_auth_methods_supported: ['none'],
				});
			case '/register':
				return fake_json(
					res,
					{
						...JSON.parse(await read_body(req)),
						client_id: 'client-1',
					},
					201,
				);
			case '/authorize': {
				const back = new URL(url.searchParams.get('redirect_uri')!);

				back.searchParams.set('code', `code-${++codes}`);
				back.searchParams.set(
					'state',
					url.searchParams.get('state')!,
				);

				return fake_reply(res, 302, { location: back.href });
			}

			case '/token': {
				const form = new URLSearchParams(await read_body(req));
				const access = `access-${form.get('code') ?? form.get('refresh_token')}`;

				issued.add(access);

				return fake_json(res, {
					access_token: access,
					token_type: 'Bearer',
					refresh_token: `refresh-${codes}`,
					expires_in: 3600,
				});
			}

			default:
				return fake_reply(res, 404, {}, 'not found');
		}
	}

	const server = createServer((req, res) => {
		handle(req, res).catch(() => fake_reply(res, 500));
	});

	origin = await listen_loopback(server);

	return { url: `${origin}/mcp`, stop: () => close_server(server) };
}
