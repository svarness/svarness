import {
	credential_schema,
	error_schema,
	exec_schema,
	list_schema,
	output_schema,
	parsed,
	process_schema,
	remote_schema,
	token_expiry,
	token_schema,
	type Remote,
} from './wire.ts';

const docker_cloud_url = 'https://connect.docker.com/sandboxes';

const token_url = 'https://hub.docker.com/v2/auth/token';

const renew_before_ms = 60_000;

export type DockerJson =
	| string
	| number
	| boolean
	| null
	| DockerJson[]
	| { [key: string]: DockerJson };

type RequestHeaders = {
	authorization?: string;
	'content-type'?: string;
	'if-match'?: string;
};

export type Fetch = (
	url: string,
	init: { method: string; headers: RequestHeaders; body?: string },
) => Promise<Response>;

type Reply = { status: number; etag: string | null; text: string };

type ExpiringToken = { token: string; expires_at: number };

type Client = {
	fetch: Fetch;
	base: string;
	key: string | undefined;
	session: ExpiringToken | undefined;
};

type EndpointClient = {
	client: Client;
	remote: Remote;
	access: ExpiringToken | undefined;
};

class DockerCloudError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = 'DockerCloudError';
		this.status = status;
	}
}

function credentials(key: string | undefined) {
	const at = key?.indexOf(':') ?? -1;

	if (!key || at < 1 || at === key.length - 1)
		throw new Error(
			'Docker Cloud Sandboxes need a key: a Docker ID and an access token with Cloud Sandboxes access, as <Docker ID>:<access token>.',
		);

	return { identifier: key.slice(0, at), secret: key.slice(at + 1) };
}

async function read(response: Response): Promise<Reply> {
	return {
		status: response.status,
		etag: response.headers.get('etag'),
		text: await response.text(),
	};
}

function headers_for(
	token: string,
	has_body: boolean,
): RequestHeaders {
	const authorization = `Bearer ${token}`;

	return has_body
		? { authorization, 'content-type': 'application/json' }
		: { authorization };
}

const fresh_enough = (token: ExpiringToken | undefined) =>
	token && token.expires_at - renew_before_ms > Date.now()
		? token.token
		: undefined;

function failure(client: Client, what: string, reply: Reply) {
	const said =
		parsed(error_schema, reply.text)?.message ??
		`HTTP ${reply.status}`;

	const secret = client.key?.slice(client.key.indexOf(':') + 1);
	const message = `${what} failed: ${said}`;

	return new DockerCloudError(
		reply.status,
		secret ? message.replaceAll(secret, '[access token]') : message,
	);
}

async function api_token(client: Client, fresh = false) {
	const { identifier, secret } = credentials(client.key);
	const kept = fresh ? undefined : fresh_enough(client.session);

	if (kept) return kept;

	const reply = await read(
		await client.fetch(token_url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ identifier, secret }),
		}),
	);

	const token = parsed(token_schema, reply.text)?.access_token;

	if (reply.status === 401)
		throw new DockerCloudError(
			401,
			'Docker refused the Docker ID and access token.',
		);

	if (reply.status !== 200 || !token)
		throw failure(client, 'Docker sign-in', reply);

	client.session = { token, expires_at: token_expiry(token) };

	return token;
}

async function call(
	client: Client,
	method: string,
	path: string,
	{
		body,
		if_match,
	}: { body?: DockerJson; if_match?: string | null } = {},
) {
	const send = async (token: string) => {
		const headers = headers_for(token, body !== undefined);

		if (if_match) headers['if-match'] = if_match;

		return read(
			await client.fetch(`${client.base}${path}`, {
				method,
				headers,
				...(body !== undefined && { body: JSON.stringify(body) }),
			}),
		);
	};

	const reply = await send(await api_token(client));

	return reply.status === 401
		? send(await api_token(client, true))
		: reply;
}

async function get_sandbox(client: Client, name: string) {
	const reply = await call(client, 'GET', `/v1/${name}`);

	if (reply.status === 404) return null;

	const remote = parsed(remote_schema, reply.text);

	if (reply.status !== 200 || !remote)
		throw failure(client, 'Sandbox read', reply);

	return { remote, etag: reply.etag };
}

async function list_sandboxes(client: Client, filter?: string) {
	const found: Remote[] = [];
	let page = '';

	do {
		const query = new URLSearchParams({ pageSize: '100' });

		if (filter) query.set('filter', filter);

		if (page) query.set('pageToken', page);

		const reply = await call(client, 'GET', `/v1/sandboxes?${query}`);
		const listed = parsed(list_schema, reply.text);

		if (reply.status !== 200 || !listed)
			throw failure(client, 'Sandbox list', reply);

		found.push(...listed.sandboxes);
		page = listed.nextPageToken;
	} while (page);

	return found;
}

async function create_sandbox(client: Client, body: DockerJson) {
	const reply = await call(client, 'POST', '/v1/sandboxes', { body });

	if (reply.status === 409) return null;

	const remote = parsed(remote_schema, reply.text);

	if (reply.status >= 300 || !remote)
		throw failure(client, 'Sandbox create', reply);

	return remote;
}

async function change_sandbox(
	client: Client,
	action: 'start' | 'stop',
	name: string,
	etag: string | null,
) {
	const reply = await call(client, 'POST', `/v1/${name}/${action}`, {
		body: {},
		if_match: etag,
	});

	if (reply.status >= 300)
		throw failure(client, `Sandbox ${action}`, reply);

	return parsed(remote_schema, reply.text);
}

async function delete_sandbox(
	client: Client,
	name: string,
	etag: string | null,
) {
	const reply = await call(
		client,
		'DELETE',
		`/v1/${name}?force=true`,
		{
			if_match: etag,
		},
	);

	if (reply.status === 404) return false;

	if (reply.status >= 300)
		throw failure(client, 'Sandbox delete', reply);

	return true;
}

async function endpoint_token(
	endpoint: EndpointClient,
	fresh = false,
) {
	const kept = fresh ? undefined : fresh_enough(endpoint.access);

	if (kept) return kept;

	const { client, remote } = endpoint;

	const reply = await call(
		client,
		'POST',
		`/v1/${remote.name}/endpoint-credentials`,
		{
			body: {
				permissions: ['sandboxesExec', 'sandboxesFilesRead'],
				ttl: '300s',
			},
		},
	);

	const credential = parsed(credential_schema, reply.text);

	if (reply.status !== 200 || !credential)
		throw failure(client, 'Sandbox credential', reply);

	endpoint.access = credential;

	return credential.token;
}

async function endpoint_call(
	endpoint: EndpointClient,
	path: string,
	method: 'GET' | 'POST',
	body?: DockerJson,
) {
	const { remote, client } = endpoint;
	const uri = remote.endpoint?.replace(/\/$/, '');

	if (!uri)
		throw new Error(`Sandbox has no endpoint: ${remote.name}`);

	const send = (token: string) =>
		client.fetch(`${uri}${path}`, {
			method,
			headers: headers_for(token, body !== undefined),
			...(body !== undefined && { body: JSON.stringify(body) }),
		});

	const response = await send(await endpoint_token(endpoint));

	return response.status === 401
		? send(await endpoint_token(endpoint, true))
		: response;
}

async function exec_command(endpoint: EndpointClient, cmd: string[]) {
	const reply = await read(
		await endpoint_call(endpoint, '/v1/processes/exec', 'POST', {
			cmd,
		}),
	);

	const result = parsed(exec_schema, reply.text);

	if (reply.status !== 200 || !result)
		throw failure(endpoint.client, 'Command', reply);

	return result;
}

async function start_process(
	endpoint: EndpointClient,
	cmd: string[],
	cwd: string,
) {
	const reply = await read(
		await endpoint_call(endpoint, '/v1/processes', 'POST', {
			cmd,
			workingDir: cwd,
		}),
	);

	const name = parsed(process_schema, reply.text)?.name;

	if (reply.status >= 300 || !name)
		throw failure(endpoint.client, 'Command', reply);

	return name;
}

async function process_output(
	endpoint: EndpointClient,
	process_name: string,
	from: string,
) {
	const reply = await read(
		await endpoint_call(
			endpoint,
			`/v1/${process_name}/output?${new URLSearchParams({ resumeFrom: from })}`,
			'GET',
		),
	);

	const output = parsed(output_schema, reply.text);

	if (reply.status !== 200 || !output)
		throw failure(endpoint.client, 'Command output', reply);

	return output;
}

async function file_content(endpoint: EndpointClient, path: string) {
	const response = await endpoint_call(
		endpoint,
		`/v1/files/content?${new URLSearchParams({ path })}`,
		'GET',
	);

	if (response.status !== 200)
		throw failure(
			endpoint.client,
			`Reading ${path}`,
			await read(response),
		);

	return new Uint8Array(await response.arrayBuffer());
}

export function docker_cloud_api(options: {
	key: string | undefined;
	fetch: Fetch;
}) {
	const client: Client = {
		fetch: options.fetch,
		base: docker_cloud_url,
		key: options.key,
		session: undefined,
	};

	return {
		get: (name: string) => get_sandbox(client, name),
		list: (filter?: string) => list_sandboxes(client, filter),
		create: (body: DockerJson) => create_sandbox(client, body),
		start: (name: string, etag: string | null) =>
			change_sandbox(client, 'start', name, etag),
		stop: (name: string, etag: string | null) =>
			change_sandbox(client, 'stop', name, etag),
		remove: (name: string, etag: string | null) =>
			delete_sandbox(client, name, etag),
		endpoint(remote: Remote) {
			const endpoint: EndpointClient = {
				client,
				remote,
				access: undefined,
			};

			return {
				exec: (cmd: string[]) => exec_command(endpoint, cmd),
				start: (cmd: string[], cwd: string) =>
					start_process(endpoint, cmd, cwd),
				output: (process_name: string, from: string) =>
					process_output(endpoint, process_name, from),
				kill: async (process_name: string) => {
					await endpoint_call(
						endpoint,
						`/v1/${process_name}/signal`,
						'POST',
						{ signal: 'kill' },
					);
				},
				file: (path: string) => file_content(endpoint, path),
			};
		},
	};
}

export type DockerCloudApi = ReturnType<typeof docker_cloud_api>;

export type Endpoint = ReturnType<DockerCloudApi['endpoint']>;
