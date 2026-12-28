import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import * as v from 'valibot';
import { object_value, type Fields } from './fields.ts';
import type { rpc_frame } from './rpc.ts';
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
function mirror(headers: Headers, { id, method, params }: Fields) {
	if (id === undefined || !v.is(v.string(), method)) return;
	headers.set('Mcp-Method', method);

	if (!v.is(object_value, params)) return;

	const name =
		method === 'resources/read'
			? params.uri
			: method === 'tools/call' || method === 'prompts/get'
				? params.name
				: undefined;

	if (!v.is(v.string(), name)) return;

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
): AsyncGenerator<unknown> {
	// SAFETY: Node and lib.dom declare different BYOB overloads for the same web stream.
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

				if (text) yield JSON.parse(text);
				data = [];
				event = '';
			} else if (line.startsWith('data:'))
				data.push(line.slice(5).replace(/^ /, ''));
			else if (line.startsWith('event:'))
				event = line.slice(6).trim();
		}

		const tail = payload();

		if (tail) yield JSON.parse(tail);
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
		message?: Fields,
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

			if (this.#version === STATELESS_PROTOCOL_VERSION)
				mirror(headers, message);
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

	async send(message: Fields, signal?: AbortSignal) {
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

		return this.#reply(response, message, active);
	}

	async #reply(
		response: Response,
		message: Fields,
		signal: AbortSignal,
	) {
		if (response.status === 202 || response.status === 204) {
			await response.body?.cancel();
			throw new McpHttpError(
				response.status,
				`MCP server accepted ${String(message.method)} without a response`,
			);
		}

		if (
			response.headers
				.get('content-type')
				?.toLowerCase()
				.includes('text/event-stream') &&
			response.body
		) {
			for await (const value of events(response.body, signal)) {
				if (this.#deliver(value, message)) return;
			}
		} else if (this.#deliver(await response.json(), message)) return;
		throw new Error(
			`MCP ${String(message.method)} ended without a response`,
		);
	}

	#deliver(value: v.InferInput<typeof rpc_frame>, request?: Fields) {
		let answered = false;

		for (const item of Array.isArray(value) ? value : [value]) {
			if (this.#closing) break;
			this.#handlers?.message(item);

			if (
				request &&
				item &&
				String(item.id) === String(request.id) &&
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
