import * as v from 'valibot';

export const LATEST_PROTOCOL_VERSION = '2025-11-25';
export const STATELESS_PROTOCOL_VERSION = '2026-07-28';

const stateless = STATELESS_PROTOCOL_VERSION;

// Valibot object schemas also accept arrays. Keep the original map, including
// vendor fields, when validating an opaque schema or a stored document.
const properties = v.looseObject({});

export type Fields = v.InferInput<typeof properties>;

export const object_value = v.custom<Fields>(
	(value) => !Array.isArray(value) && v.is(properties, value),
);

export const rpc_frame = v.pipe(
	v.unknown(),
	v.check((value) => !Array.isArray(value)),
	v.looseObject({ jsonrpc: v.literal('2.0') }),
);

export type TransportHandlers = {
	message: (value: v.InferInput<typeof rpc_frame>) => void;
	close: (error: Error) => void;
};

export type McpTransport = {
	start(handlers: TransportHandlers): Promise<void>;
	send(message: Fields, signal?: AbortSignal): Promise<void>;
	close(): Promise<void>;
	set_protocol_version?(version: string): void;
};

export class McpHttpError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = 'McpHttpError';
		this.status = status;
	}
}

const request_id = v.union([v.number(), v.string()]);

export type ClientOptions = {
	name: string;
	version: string;
	roots?: { uri: string; name?: string }[];
	timeout?: number;
	protocol?: 'auto' | typeof stateless;
};

const versions = v.picklist([
	LATEST_PROTOCOL_VERSION,
	'2025-06-18',
	'2025-03-26',
	'2024-11-05',
]);

class RpcError extends Error {}

type Pending = {
	resolve: (value: Fields) => void;
	reject: (error: Error) => void;
};

// One request table per connection. Transport writes can complete before or
// after their replies, and a cancelled request can still receive a late reply.
export class Rpc {
	readonly #pending = new Map<number, Pending>();
	readonly #transport: McpTransport;
	readonly #options: ClientOptions;
	readonly #client;
	#next = 0;
	#closed = false;
	#stateless = false;

	constructor(transport: McpTransport, options: ClientOptions) {
		this.#transport = transport;
		this.#options = options;
		this.#client = {
			clientInfo: { name: options.name, version: options.version },
			capabilities: options.roots ? { roots: {} } : {},
		};
	}

	async start(
		changed: () => void,
		disconnected: (error: Error) => void,
	) {
		await this.#transport.start({
			message: (message) => this.#receive(message, changed),
			close: (error) => {
				if (this.#closed) return;
				this.#end(error);
				disconnected(error);
			},
		});

		if (this.#options.protocol === stateless) return this.#discover();
		let hello: Fields;

		try {
			hello = await this.request('initialize', {
				protocolVersion: LATEST_PROTOCOL_VERSION,
				...this.#client,
			});
		} catch (error) {
			// Stateless servers can reject initialize instead of selecting
			// their revision. Do not retry transport or sign-in failures.
			if (
				error instanceof RpcError ||
				(error instanceof McpHttpError && error.status === 400)
			)
				return this.#discover();
			throw error;
		}

		if (hello.protocolVersion === stateless) return this.#discover();
		const version = hello.protocolVersion;

		if (!v.is(versions, version))
			throw new Error(`Unsupported MCP version: ${String(version)}`);
		this.#transport.set_protocol_version?.(version);
		await this.#transport.send(
			{
				jsonrpc: '2.0',
				method: 'notifications/initialized',
			},
			AbortSignal.timeout(this.#timeout),
		);

		return hello;
	}

	async #discover() {
		this.#stateless = true;
		this.#transport.set_protocol_version?.(stateless);
		const result = await this.request('server/discover');

		if (
			!Array.isArray(result.supportedVersions) ||
			!result.supportedVersions.includes(stateless)
		)
			throw new Error('No supported MCP protocol version');

		return result;
	}

	#answer(method: string) {
		if (method === 'ping') return {};

		if (method === 'roots/list' && this.#options.roots)
			return { roots: this.#options.roots };
	}

	#receive(
		message: v.InferInput<typeof rpc_frame>,
		changed: () => void,
	) {
		if (this.#closed) return;
		const frame = v.safeParse(rpc_frame, message);

		if (!frame.success) return;
		const { id, method, result, error, params } = frame.output;

		if (typeof method === 'string') {
			if (id !== undefined) {
				const answer = this.#answer(method);

				const reply = answer
					? { result: answer }
					: {
							error: {
								code: -32601,
								message: 'Unknown method ' + method,
							},
						};

				void this.#transport
					.send({ jsonrpc: '2.0', id, ...reply })
					.catch(() => {});
			} else if (method === 'notifications/tools/list_changed')
				changed();
			else if (
				method === 'notifications/cancelled' &&
				v.is(object_value, params)
			)
				this.#pending
					.get(Number(params.requestId))
					?.reject(new Error('MCP request cancelled by server'));

			return;
		}

		if (!v.is(request_id, id)) return;
		const pending = this.#pending.get(Number(id));

		if (v.is(object_value, error))
			pending?.reject(
				new RpcError(String(error.message ?? error.code)),
			);
		else if (v.is(object_value, result)) pending?.resolve(result);
		else pending?.reject(new Error('Invalid MCP response'));
	}

	get #timeout() {
		return Math.ceil(this.#options.timeout ?? 30_000);
	}

	async request(
		method: string,
		params: Fields = {},
		signal?: AbortSignal,
	): Promise<Fields> {
		// Continuations share the original call's timeout and cancellation.
		const timeout = AbortSignal.timeout(this.#timeout);

		const lifetime = signal
			? AbortSignal.any([timeout, signal])
			: timeout;

		if (!this.#stateless) return this.#send(method, params, lifetime);
		let next = { ...params };

		for (;;) {
			const result = await this.#send(method, next, lifetime);

			if (!result.resultType || result.resultType === 'complete')
				return result;

			const input = this.#continuation(result);
			next = { ...params, ...input };
		}
	}

	// A stateless server asks for roots in a continuation, rather
	// than by issuing a separate JSON-RPC request to the client.
	#continuation(result: Fields) {
		if (
			result.resultType !== 'input_required' ||
			!v.is(object_value, result.inputRequests)
		)
			throw new Error(
				'Unsupported MCP response: ' + String(result.resultType),
			);

		const answers = Object.entries(result.inputRequests).map(
			([key, request]) => {
				const answer =
					v.is(object_value, request) &&
					typeof request.method === 'string'
						? this.#answer(request.method)
						: undefined;

				if (!answer) throw new Error('Unsupported MCP input request');

				return [key, answer];
			},
		);

		if (!answers.length)
			throw new Error('Missing MCP input requests');

		return {
			inputResponses: Object.fromEntries(answers),
			requestState: result.requestState,
		};
	}

	async #send(
		method: string,
		params: Fields,
		signal: AbortSignal,
	): Promise<Fields> {
		if (this.#closed) throw new Error('MCP connection closed');
		signal.throwIfAborted();
		const id = ++this.#next;

		const { promise, resolve, reject } =
			Promise.withResolvers<Fields>();

		this.#pending.set(id, { resolve, reject });

		const cancel = () => {
			reject(signal.reason);

			if (!this.#stateless && method !== 'initialize')
				void this.#transport
					.send({
						jsonrpc: '2.0',
						method: 'notifications/cancelled',
						params: { requestId: id },
					})
					.catch(() => {});
		};

		signal.addEventListener('abort', cancel, { once: true });

		if (this.#stateless)
			params = {
				...params,
				_meta: {
					'io.modelcontextprotocol/protocolVersion': stateless,
					'io.modelcontextprotocol/clientInfo':
						this.#client.clientInfo,
					'io.modelcontextprotocol/clientCapabilities':
						this.#client.capabilities,
				},
			};

		try {
			void this.#transport
				.send({ jsonrpc: '2.0', id, method, params }, signal)
				.catch(reject);

			return await promise;
		} finally {
			signal.removeEventListener('abort', cancel);
			this.#pending.delete(id);
		}
	}

	#end(error: Error) {
		this.#closed = true;

		for (const request of this.#pending.values())
			request.reject(error);
		this.#pending.clear();
	}

	async close() {
		this.#end(new Error('MCP connection closed'));
		await this.#transport.close();
	}
}
