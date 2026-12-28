import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { McpTransport, TransportHandlers } from './transport.ts';
import { STATELESS_PROTOCOL_VERSION } from './versions.ts';

type Options = {
	url: string;
	headers: Record<string, string>;
	fetch?: typeof globalThis.fetch;
};

export class McpHttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = 'McpHttpError';
		this.status = status;
	}
}

// Stateless requests mirror their method and tool, prompt or resource
// name in HTTP headers. Non-ASCII or ambiguous values use MCP's base64 form.
function mirror(headers: Headers, method: string, params: unknown) {
	headers.set('Mcp-Method', method);

	if (!params || typeof params !== 'object') return;

	const name =
		method === 'resources/read' && 'uri' in params
			? params.uri
			: (method === 'tools/call' || method === 'prompts/get') &&
				  'name' in params
				? params.name
				: undefined;

	if (typeof name !== 'string') return;

	const plain =
		name.trim() === name &&
		/^[ -~]*$/.test(name) &&
		!/^=\?base64\?.*\?=$/.test(name);

	headers.set(
		'Mcp-Name',
		plain
			? name
			: `=?base64?${Buffer.from(name).toString('base64')}?=`,
	);
}

async function* events(
	body: NonNullable<Response['body']>,
	signal: AbortSignal,
) {
	// Node and lib.dom declare different BYOB overloads for the same web stream.
	const input = Readable.fromWeb(body as ReadableStream, { signal });
	const lines = createInterface({ input, crlfDelay: Infinity });
	let event = '';
	let data: string[] = [];

	const payload = () =>
		!event || event === 'message' ? data.join('\n').trim() : '';

	try {
		for await (const line of lines) {
			if (!line) {
				const text = payload();

				if (text) yield JSON.parse(text) as unknown;
				data = [];
				event = '';
			} else if (line.startsWith('data:'))
				data.push(line.slice(5).replace(/^ /, ''));
			else if (line.startsWith('event:'))
				event = line.slice(6).trim();
		}

		const tail = payload();

		if (tail) yield JSON.parse(tail) as unknown;
	} finally {
		input.destroy();
	}
}

export class StreamableHttpTransport implements McpTransport {
	readonly #options: Options;
	readonly #controller = new AbortController();
	#handlers?: TransportHandlers;
	#session?: string;
	#version?: string;
	#closing?: Promise<void>;

	constructor(options: Options) {
		this.#options = options;
	}

	async start(handlers: TransportHandlers) {
		if (this.#handlers || this.#closing)
			throw new Error('MCP transport already used');
		this.#handlers = handlers;
	}

	set_protocol_version(version: string) {
		this.#version = version;

		if (version === STATELESS_PROTOCOL_VERSION)
			this.#session = undefined;
	}

	async #request(
		method: string,
		signal: AbortSignal,
		message?: Record<string, unknown>,
	) {
		const { url, fetch = globalThis.fetch } = this.#options;
		const headers = new Headers(this.#options.headers);

		if (this.#session) headers.set('Mcp-Session-Id', this.#session);

		if (this.#version)
			headers.set('MCP-Protocol-Version', this.#version);

		if (method === 'GET') headers.set('Accept', 'text/event-stream');

		if (message) {
			headers.set('Content-Type', 'application/json');
			headers.set('Accept', 'application/json, text/event-stream');

			if (
				this.#version === STATELESS_PROTOCOL_VERSION &&
				message.id !== undefined &&
				typeof message.method === 'string'
			)
				mirror(headers, message.method, message.params);
		}

		signal.throwIfAborted();

		const response = await fetch(url, {
			method,
			headers,
			body: JSON.stringify(message),
			signal,
		});

		if (!response.ok) {
			const detail = (await response.text()).trim();
			throw new McpHttpError(
				response.status,
				`MCP HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
			);
		}

		const session = response.headers.get('Mcp-Session-Id');

		if (session && this.#version !== STATELESS_PROTOCOL_VERSION)
			this.#session = session;

		return response;
	}

	async send(message: Record<string, unknown>, signal?: AbortSignal) {
		if (!this.#handlers || this.#closing)
			throw new Error('MCP connection closed');

		if (
			this.#version === STATELESS_PROTOCOL_VERSION &&
			message.method === 'notifications/cancelled'
		)
			return;
		const lifetime = this.#controller.signal;

		const active = signal
			? AbortSignal.any([signal, lifetime])
			: lifetime;

		const response = await this.#request('POST', active, message);

		if (message.id === undefined || !message.method) {
			await response.body?.cancel();

			if (message.method === 'notifications/initialized') {
				// Servers may decline the optional notification stream (405).
				// A failed GET does not invalidate a working POST connection.
				void this.#listen(lifetime).catch(() => {});
			}

			return;
		}

		if (response.status === 202 || response.status === 204) {
			await response.body?.cancel();
			throw new McpHttpError(
				response.status,
				`MCP server accepted ${message.method} without a response`,
			);
		}

		if (
			response.headers
				.get('content-type')
				?.toLowerCase()
				.includes('text/event-stream') &&
			response.body
		) {
			for await (const value of events(response.body, active)) {
				if (this.#deliver(value, message.id)) return;
			}
		} else if (this.#deliver(await response.json(), message.id))
			return;
		throw new Error(`MCP ${message.method} ended without a response`);
	}

	#deliver(value: unknown, id?: unknown) {
		let answered = false;

		for (const item of Array.isArray(value) ? value : [value]) {
			if (this.#closing) break;
			this.#handlers?.message(item);

			if (
				id !== undefined &&
				item &&
				String(item.id) === String(id) &&
				!item.method
			)
				answered = true;
		}

		return answered;
	}

	async #listen(signal: AbortSignal) {
		const response = await this.#request('GET', signal);

		if (!response.body) return;

		if (
			!response.headers
				.get('content-type')
				?.toLowerCase()
				.includes('text/event-stream')
		) {
			await response.body.cancel();

			return;
		}

		for await (const value of events(response.body, signal))
			this.#deliver(value);
	}

	close() {
		return (this.#closing ??= this.#stop());
	}

	async #stop() {
		this.#controller.abort();

		if (!this.#session) return;

		try {
			const response = await this.#request(
				'DELETE',
				AbortSignal.timeout(1000),
			);

			await response.body?.cancel();
		} catch {
			// Session termination is best effort.
		}
	}
}
