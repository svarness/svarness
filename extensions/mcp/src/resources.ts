import type {
	ExtensionCheckedTool,
	ExtensionTool,
	ExtensionToolResult,
} from 'svarness';
import type {
	McpConnection,
	Resource,
	ResourceTemplate,
} from './client.ts';
import { error_text } from './config.ts';
import { McpHttpError } from './rpc.ts';

type ResourceClient = Pick<
	McpConnection,
	| 'server_capabilities'
	| 'list_resources'
	| 'list_resources_page'
	| 'list_resource_templates'
	| 'list_resource_templates_page'
	| 'read_resource'
>;

export type ResourceServer = { name: string; client: ResourceClient };

const app_mime = 'text/html;profile=mcp-app';

function is_app(uri: string, mime: string | undefined): boolean {
	return (
		uri.startsWith('ui://') ||
		mime?.replaceAll(' ', '').toLowerCase() === app_mime
	);
}

async function retried<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		const status = error instanceof McpHttpError ? error.status : 0;

		if (status === 408 || status === 429 || status >= 500)
			return await run();

		throw error;
	}
}

function error_result(text: string): ExtensionToolResult {
	return { text, is_error: true };
}

const resource_entry = (resource: Resource) => ({
	uri: resource.uri,
	name: resource.name,
	title: resource.title,
	description: resource.description,
	mimeType: resource.mimeType,
	size: resource.size,
});

const template_entry = (template: ResourceTemplate) => ({
	uriTemplate: template.uriTemplate,
	name: template.name,
	title: template.title,
	description: template.description,
	mimeType: template.mimeType,
});

function contents_text(
	contents: Awaited<
		ReturnType<McpConnection['read_resource']>
	>['contents'],
): string {
	const shown = contents.filter((c) => !is_app(c.uri, c.mimeType));

	const parts = shown.map((c) =>
		'text' in c
			? c.text
			: `[${c.mimeType ?? 'binary'} content of ${c.uri}: not shown]`,
	);

	return parts.join('\n') || '(the resource has no content)';
}

type Kind = {
	name: string;
	description: string;
	key: 'resources' | 'resourceTemplates';
	page: (
		client: ResourceClient,
		cursor: string | undefined,
	) => Promise<{ items: object[]; next?: string }>;
	all: (client: ResourceClient) => Promise<object[]>;
};

const without_apps = <T>(
	items: T[],
	uri: (item: T) => string,
	mime: (item: T) => string | undefined,
) => items.filter((item) => !is_app(uri(item), mime(item)));

const kinds: Kind[] = [
	{
		name: 'list_mcp_resources',
		description:
			'List the resources MCP servers offer, as JSON. With server, one page of that server (pass cursor from nextCursor for the next page); without, every resource of every server.',
		key: 'resources',
		async page(client, cursor) {
			const page = await retried(() =>
				client.list_resources_page(cursor),
			);

			return {
				items: without_apps(
					page.resources,
					(r) => r.uri,
					(r) => r.mimeType,
				).map(resource_entry),
				next: page.next_cursor,
			};
		},
		async all(client) {
			const all = await retried(() => client.list_resources());

			return without_apps(
				all,
				(r) => r.uri,
				(r) => r.mimeType,
			).map(resource_entry);
		},
	},
	{
		name: 'list_mcp_resource_templates',
		description:
			'List the URI templates of resources MCP servers do not list directly, as JSON. With server, one page of that server (pass cursor from nextCursor for the next page); without, every template of every server.',
		key: 'resourceTemplates',
		async page(client, cursor) {
			const page = await retried(() =>
				client.list_resource_templates_page(cursor),
			);

			return {
				items: without_apps(
					page.resource_templates,
					(t) => t.uriTemplate,
					(t) => t.mimeType,
				).map(template_entry),
				next: page.next_cursor,
			};
		},
		async all(client) {
			const all = await retried(() =>
				client.list_resource_templates(),
			);

			return without_apps(
				all,
				(t) => t.uriTemplate,
				(t) => t.mimeType,
			).map(template_entry);
		},
	},
];

function unknown_server(
	name: string,
	servers: readonly ResourceServer[],
): string {
	return `No MCP server named ${name} offers resources. Servers: ${servers.map((s) => s.name).join(', ')}.`;
}

const list_parameters = {
	type: 'object',
	properties: {
		server: {
			type: 'string',
			description: 'An MCP server name; omit to list all servers.',
		},
		cursor: {
			type: 'string',
			description: 'With server: nextCursor of the previous page.',
		},
	},
} as const;

function list_tool(
	kind: Kind,
	servers: readonly ResourceServer[],
): ExtensionCheckedTool<typeof list_parameters> {
	return {
		name: kind.name,
		description: kind.description,
		parameters: list_parameters,
		checked: true,
		async run(args): Promise<ExtensionToolResult> {
			const wanted = args.server || undefined;

			if (wanted !== undefined) {
				const server = servers.find((s) => s.name === wanted);

				if (!server)
					return error_result(unknown_server(wanted, servers));

				try {
					const page = await kind.page(
						server.client,
						args.cursor || undefined,
					);

					return {
						text: JSON.stringify({
							server: wanted,
							[kind.key]: page.items.map((item) => ({
								server: wanted,
								...item,
							})),
							nextCursor: page.next,
						}),
					};
				} catch (error) {
					return error_result(
						`MCP ${wanted} ${kind.name} failed: ${error_text(error)}`,
					);
				}
			}

			const found: object[] = [];
			const errors: string[] = [];

			for (const server of servers) {
				try {
					for (const item of await kind.all(server.client))
						found.push({ server: server.name, ...item });
				} catch (error) {
					errors.push(`${server.name}: ${error_text(error)}`);
				}
			}

			return {
				text: JSON.stringify({
					[kind.key]: found,
					errors: errors.length > 0 ? errors : undefined,
				}),
			};
		},
	};
}

const read_parameters = {
	type: 'object',
	properties: {
		server: { type: 'string', description: 'An MCP server name.' },
		uri: { type: 'string', description: 'The resource URI.' },
	},
	required: ['server', 'uri'],
} as const;

function read_resource_tool(
	servers: readonly ResourceServer[],
): ExtensionCheckedTool<typeof read_parameters> {
	return {
		name: 'read_mcp_resource',
		description:
			'Read a resource of an MCP server by server name and uri (from list_mcp_resources or a resource template). Text is returned as text; images and other binary content are not shown yet.',
		parameters: read_parameters,
		checked: true,
		async run(args, signal): Promise<ExtensionToolResult> {
			const { server: name, uri } = args;

			const server = servers.find((s) => s.name === name);

			if (!server) return error_result(unknown_server(name, servers));

			try {
				const result = await retried(() =>
					server.client.read_resource(uri, { signal }),
				);

				return { text: contents_text(result.contents) };
			} catch (error) {
				return error_result(
					`MCP ${name} could not read ${uri}: ${error_text(error)}`,
				);
			}
		},
	};
}

export function resource_tools(
	connected: readonly ResourceServer[],
): ExtensionTool[] {
	const servers = connected.filter(
		(server) => server.client.server_capabilities?.resources,
	);

	return servers.length === 0
		? []
		: [
				...kinds.map((kind) => list_tool(kind, servers)),
				read_resource_tool(servers),
			];
}
