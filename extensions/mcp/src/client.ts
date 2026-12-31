import * as v from 'valibot';
import type { CacheEntry } from './catalog.ts';
import { object_value, type Fields } from './fields.ts';
import { Rpc, type ClientOptions } from './rpc.ts';
import type { McpTransport } from './transport.ts';

export {
	McpHttpError,
	StdioTransport,
	StreamableHttpTransport,
	type McpTransport,
} from './transport.ts';

const text = v.optional(v.string());

const tool = v.looseObject({
	name: v.string(),
	title: text,
	description: text,
	inputSchema: object_value,
	outputSchema: v.optional(object_value),
});

const resource_fields = {
	name: text,
	description: text,
	title: text,
	mimeType: text,
};

const resource = v.looseObject({
	...resource_fields,
	uri: v.string(),
	size: v.optional(v.number()),
});

const template = v.looseObject({
	...resource_fields,
	uriTemplate: v.string(),
});

const contents = v.looseObject({
	uri: v.string(),
	mimeType: text,
	text,
	blob: text,
});

const call_result = v.looseObject({
	content: v.optional(
		v.array(
			v.looseObject({
				type: v.string(),
				text,
				data: text,
				mimeType: text,
				name: text,
				uri: text,
				resource: v.optional(contents),
			}),
		),
		[],
	),
	structuredContent: v.optional(v.unknown()),
	isError: v.optional(v.boolean()),
});

const catalog = v.object({
	tools: v.array(tool),
	instructions: text,
	resources: v.boolean(),
});

export type Tool = v.InferOutput<typeof tool>;

export type CallToolResult = v.InferOutput<typeof call_result>;

export type Resource = v.InferOutput<typeof resource> & {
	name: string;
};

export type ResourceTemplate = v.InferOutput<typeof template> & {
	name: string;
};

export type Catalog = v.InferOutput<typeof catalog>;

export type ConnectionOptions = ClientOptions & {
	transport: () => McpTransport;
	on_catalog?: (catalog: Catalog, cached: boolean) => void;
	on_error?: (cause: unknown) => void;
};

async function pages<T>(
	page: (
		cursor?: string,
	) => Promise<{ items: T[]; next_cursor?: string }>,
) {
	const items: T[] = [];
	let cursor: string | undefined;
	const seen = new Set<string>();

	do {
		const result = await page(cursor);
		items.push(...result.items);
		cursor = result.next_cursor;

		if (cursor) {
			if (seen.has(cursor))
				throw new Error('MCP server repeated a page cursor');
			seen.add(cursor);
		}
	} while (cursor);

	return items;
}

function cursor_of(page: Fields) {
	const cursor = page.nextCursor;

	if (cursor === undefined || cursor === null || cursor === '')
		return;

	if (typeof cursor !== 'string')
		throw new Error('Invalid MCP page cursor');

	return cursor;
}

/** One server. A cached catalog can advertise tools, but never authorizes a call. */
export class McpConnection {
	readonly #options: ConnectionOptions;
	#rpc?: Rpc;
	#ready?: Promise<Rpc>;
	#catalog?: Catalog;
	#refresh?: Promise<void>;
	#dirty = false;
	#closed = false;

	constructor(options: ConnectionOptions) {
		this.#options = options;
	}

	get server_capabilities() {
		return this.#catalog?.resources ? { resources: {} } : {};
	}

	async start(cached?: CacheEntry['catalog']): Promise<Catalog> {
		if (!this.#ready && !this.#closed && v.is(catalog, cached)) {
			this.#catalog = cached;
			this.#options.on_catalog?.(cached, true);

			return cached;
		}

		await this.#connect();

		return this.#catalog!;
	}

	async #connect() {
		if (this.#closed) throw new Error('MCP connection closed');
		this.#ready ??= this.#open().catch(async (error) => {
			await this.#fail(error);
			throw error;
		});
		const rpc = await this.#ready;

		if (this.#refresh) await this.#refresh;

		return rpc;
	}

	async #open() {
		const rpc = new Rpc(this.#options.transport(), this.#options);
		this.#rpc = rpc;
		const live: Catalog = { tools: [], resources: false };

		const hello = await rpc.start(
			() => {
				if (
					!this.#closed &&
					(this.#refresh || this.#catalog === live)
				)
					void this.#reload(rpc, live).catch((error) =>
						this.#fail(error),
					);
			},
			(error) => void this.#fail(error),
		);

		if (!v.is(object_value, hello.capabilities))
			throw new Error('Invalid MCP capabilities');
		live.resources = Boolean(hello.capabilities.resources);

		if (typeof hello.instructions === 'string')
			live.instructions = hello.instructions;

		if (hello.capabilities.tools) await this.#reload(rpc, live);
		else this.#publish(live);

		return rpc;
	}

	#publish(current: Catalog) {
		if (this.#closed) return;
		this.#catalog = current;
		this.#options.on_catalog?.(current, false);
	}

	// Coalesce bursts without losing a change sent while a page is in flight.
	#reload(rpc: Rpc, live: Catalog) {
		this.#dirty = true;
		this.#refresh ??= Promise.resolve()
			.then(async () => {
				do {
					this.#dirty = false;
					live.tools = await pages(async (cursor) => {
						const page = await rpc.request(
							'tools/list',
							cursor ? { cursor } : {},
						);

						return {
							items: v.parse(v.array(tool), page.tools),
							next_cursor: cursor_of(page),
						};
					});
				} while (this.#dirty && !this.#closed);

				this.#publish(live);
			})
			.finally(() => {
				this.#refresh = undefined;
			});

		return this.#refresh;
	}

	async call_tool(
		name: string,
		args: Fields,
		options?: { signal?: AbortSignal },
	): Promise<CallToolResult> {
		options?.signal?.throwIfAborted();
		const rpc = await this.#connect();

		if (!this.#catalog?.tools.some((t) => t.name === name))
			throw new Error(`Unknown MCP tool ${name}`);

		const result = await rpc.request(
			'tools/call',
			{ name, arguments: args },
			options?.signal,
		);

		return v.parse(call_result, result);
	}

	async list_resources_page(cursor?: string) {
		const rpc = await this.#connect();

		const page = await rpc.request(
			'resources/list',
			cursor ? { cursor } : {},
		);

		const resources = v
			.parse(v.array(resource), page.resources)
			.map((r) => ({ ...r, name: r.name ?? r.uri }));

		return { resources, next_cursor: cursor_of(page) };
	}

	list_resources() {
		return pages(async (cursor) => {
			const { resources: items, next_cursor } =
				await this.list_resources_page(cursor);

			return { items, next_cursor };
		});
	}

	async list_resource_templates_page(cursor?: string) {
		const rpc = await this.#connect();

		const page = await rpc.request(
			'resources/templates/list',
			cursor ? { cursor } : {},
		);

		const resource_templates = v
			.parse(v.array(template), page.resourceTemplates)
			.map((r) => ({ ...r, name: r.name ?? r.uriTemplate }));

		return { resource_templates, next_cursor: cursor_of(page) };
	}

	list_resource_templates() {
		return pages(async (cursor) => {
			const { resource_templates: items, next_cursor } =
				await this.list_resource_templates_page(cursor);

			return { items, next_cursor };
		});
	}

	async read_resource(
		uri: string,
		options?: { signal?: AbortSignal },
	) {
		options?.signal?.throwIfAborted();
		const rpc = await this.#connect();

		const result = await rpc.request(
			'resources/read',
			{ uri },
			options?.signal,
		);

		return { contents: v.parse(v.array(contents), result.contents) };
	}

	async #fail(cause: unknown) {
		if (this.#closed) return;
		this.#options.on_error?.(cause);
		await this.close().catch(() => {});
	}

	async close() {
		if (this.#closed) return;
		this.#closed = true;
		await this.#rpc?.close();
	}
}
