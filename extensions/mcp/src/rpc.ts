import { McpHttpError, type McpTransport } from './transport.ts';
import {
	LATEST_PROTOCOL_VERSION,
	STATELESS_PROTOCOL_VERSION as stateless,
} from './versions.ts';

export type Fields = Record<string, unknown>;

export const object = (value: unknown): value is Fields =>
	value !== null &&
	typeof value === 'object' &&
	!Array.isArray(value);

export type ClientOptions = {
	name: string;
	version: string;
	roots?: { uri: string; name?: string }[];
	timeout?: number;
	protocol?: 'auto' | typeof stateless;
};

const versions = [
	LATEST_PROTOCOL_VERSION,
	'2025-06-18',
	'2025-03-26',
	'2024-11-05',
];

class RpcError extends Error {}

type Pending = {
	resolve: (value: Fields) => void;
	reject: (error: unknown) => void;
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

		if (typeof version !== 'string' || !versions.includes(version))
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

	#receive(message: unknown, changed: () => void) {
		if (this.#closed || !object(message) || message.jsonrpc !== '2.0')
			return;
		const { id, method, result, error, params } = message;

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
			else if (method === 'notifications/cancelled' && object(params))
				this.#pending
					.get(Number(params.requestId))
					?.reject(new Error('MCP request cancelled by server'));

			return;
		}

		if (typeof id !== 'number' && typeof id !== 'string') return;
		const pending = this.#pending.get(Number(id));

		if (object(error))
			pending?.reject(
				new RpcError(String(error.message ?? error.code)),
			);
		else if (object(result)) pending?.resolve(result);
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
		let input: Fields = {};

		for (;;) {
			const result = await this.#send(
				method,
				{ ...params, ...input },
				lifetime,
			);

			if (!result.resultType || result.resultType === 'complete')
				return result;

			// A stateless server asks for roots in a continuation, rather
			// than by issuing a separate JSON-RPC request to the client.
			if (
				result.resultType !== 'input_required' ||
				!object(result.inputRequests)
			)
				throw new Error(
					'Unsupported MCP response: ' + String(result.resultType),
				);

			const answers = Object.entries(result.inputRequests).map(
				([key, request]) => {
					const answer =
						object(request) && typeof request.method === 'string'
							? this.#answer(request.method)
							: undefined;

					if (!answer)
						throw new Error('Unsupported MCP input request');

					return [key, answer];
				},
			);

			if (!answers.length)
				throw new Error('Missing MCP input requests');
			input = {
				inputResponses: Object.fromEntries(answers),
				requestState: result.requestState,
			};
		}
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
