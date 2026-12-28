import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ExtensionJson } from 'svarness';
import * as v from 'valibot';
import { exposure_fields, type Exposures } from './exposure.ts';
import { STATELESS_PROTOCOL_VERSION } from './versions.ts';

export type McpFiles = { user: string; project: string };

export type McpSource = 'user' | 'project';

type Common = {
	name: string;
	source: McpSource;
	project_override?: 'basic' | 'requires_trust';
	enabled: boolean;
	lazy?: boolean;
	protocol?: 'auto' | typeof STATELESS_PROTOCOL_VERSION;
	timeout_ms: number | undefined;
	description: string | undefined;
	exposures: Exposures;
};

export type McpServer = Common &
	(
		| {
				kind: 'stdio';
				command: string;
				args: string[];
				env: Record<string, string>;
				cwd: string;
		  }
		| {
				kind: 'http';
				url: string;
				headers: Record<string, string>;
				oauth: McpOAuthSettings | undefined;
		  }
	);

type LoadedMcp = {
	servers: McpServer[];
	problems: string[];
	untrusted: string[];
};

type Made<T> = { ok: true; value: T } | { ok: false; error: string };

export const json_value: v.GenericSchema<ExtensionJson> = v.lazy(() =>
	v.union([
		v.string(),
		v.number(),
		v.boolean(),
		v.null(),
		v.array(json_value),
		v.record(v.string(), json_value),
	]),
);

export const error_text = (error: unknown) =>
	error instanceof Error ? error.message : String(error);

export const json_object = v.record(v.string(), json_value);

const mcp_file_schema = v.looseObject({ mcpServers: json_object });

const override_fields = {
	enabled: v.optional(v.boolean('enabled must be a boolean')),
	timeout: v.optional(
		v.message(
			v.pipe(v.number(), v.gtValue(0)),
			'timeout must be a positive number of seconds',
		),
	),
};

const server_fields = v.looseObject({
	enabled: override_fields.enabled,
	protocol: v.optional(
		v.picklist(
			['auto', STATELESS_PROTOCOL_VERSION],
			`protocol must be "auto" or "${STATELESS_PROTOCOL_VERSION}"`,
		),
	),
	description: v.optional(v.string('description must be a string')),
	timeout: override_fields.timeout,
	lazy: v.optional(v.boolean('lazy must be a boolean')),
});

// Valibot object and record schemas also accept arrays.
const object_value = v.custom<Record<string, unknown>>(
	(value) =>
		typeof value === 'object' &&
		value !== null &&
		!Array.isArray(value),
);

const string_map = v.pipe(
	object_value,
	v.record(v.string(), v.string()),
);

const stdio_fields = v.object({
	command: v.string(),
	args: v.optional(
		v.message(
			v.array(v.string()),
			'args must be an array of strings',
		),
	),
	env: v.optional(
		v.message(string_map, 'env must map names to strings'),
	),
	cwd: v.optional(v.string('cwd must be a string')),
});

const loopback = (url: URL) =>
	url.protocol === 'http:' &&
	['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);

export const is_oauth_endpoint = (url: URL): boolean =>
	url.protocol === 'https:' || loopback(url);

const callback_uri = v.message(
	v.pipe(
		v.string(),
		v.check((value) => {
			const url = URL.parse(value);

			return !!url && loopback(url) && !url.search && !url.hash;
		}),
	),
	'oauth.callbackUrl must be an http URI on localhost, 127.0.0.1, or [::1] without query or fragment',
);

const metadata_url = v.message(
	v.pipe(
		v.string(),
		v.transform((value) => URL.parse(value)),
		v.nonNullable(v.instance(URL)),
		v.check(is_oauth_endpoint),
	),
	'oauth.authServerMetadataUrl must be an https URL, or http on localhost, 127.0.0.1, or [::1]',
);

// Check related fields together so the first bad setting wins.
const oauth_schema = v.lazy((input) => {
	if (!v.is(object_value, input))
		return v.never('oauth must be an object');

	return v.looseObject({
		clientId: v.optional(v.string('oauth.clientId must be a string')),
		clientSecret: v.optional(
			v.string('oauth.clientSecret must be a string'),
		),
		callbackPort: v.optional(
			v.message(
				v.pipe(
					v.number(),
					v.integer(),
					v.minValue(1),
					v.maxValue(65535),
				),
				'oauth.callbackPort must be a port number',
			),
		),
		callbackUrl: v.optional(
			v.pipe(
				callback_uri,
				v.check((value) => {
					const port = URL.parse(value)?.port;

					return (
						!port ||
						input.callbackPort === undefined ||
						Number(port) === input.callbackPort
					);
				}, 'oauth.callbackUrl and oauth.callbackPort name different ports'),
			),
		),
		scope: v.optional(v.string('oauth.scope must be a string')),
		clientName: v.optional(
			v.message(
				v.pipe(
					v.string(),
					v.check((name) => !!name.trim()),
				),
				'oauth.clientName must be a non-empty string',
			),
		),
		clientRegistration: v.optional(
			v.pipe(
				v.picklist(
					['auto', 'dcr', 'cimd'],
					'oauth.clientRegistration must be "auto", "dcr", or "cimd"',
				),
				v.check(
					(kind) =>
						kind !== 'cimd' ||
						(input.clientId === undefined &&
							input.clientName === undefined),
					'oauth.clientRegistration "cimd" cannot be combined with oauth.clientId or oauth.clientName',
				),
				v.check(
					(kind) => kind !== 'cimd',
					'oauth.clientRegistration "cimd" is not supported: there are no Client ID Metadata Documents',
				),
			),
		),
		authServerMetadataUrl: v.optional(metadata_url),
	});
});

export type McpOAuthSettings = v.InferOutput<typeof oauth_schema>;

const http_fields = v.object({
	url: v.pipe(
		v.string(),
		v.check((value) => {
			const url = URL.parse(value);

			return url?.protocol === 'http:' || url?.protocol === 'https:';
		}, 'url must be an http or https URL'),
	),
	headers: v.optional(
		v.message(string_map, 'headers must map names to strings'),
	),
	oauth: v.optional(oauth_schema),
});

type ConfigEnv = Readonly<Record<string, string | undefined>>;

export function expand_env(
	text: string,
	env: ConfigEnv,
): Made<string> {
	const missing: string[] = [];

	const expanded = text.replace(
		/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g,
		(_match, name: string) => {
			const value = env[name];

			if (value === undefined) missing.push(name);

			return value ?? '';
		},
	);

	return missing.length > 0
		? { ok: false, error: `\${${missing[0]}} is not set` }
		: { ok: true, value: expanded };
}

function expand_record(
	record: Readonly<Record<string, string>> | undefined,
	env: ConfigEnv,
): Made<Record<string, string>> {
	const out: Record<string, string> = {};

	for (const [key, text] of Object.entries(record ?? {})) {
		const result = expand_env(text, env);

		if (!result.ok)
			return { ok: false, error: `${key}: ${result.error}` };
		out[key] = result.value;
	}

	return { ok: true, value: out };
}

function stdio_server(
	common: Common,
	config: v.InferOutput<typeof stdio_fields>,
	cwd: string,
	env: ConfigEnv,
): Made<McpServer> {
	const expanded = expand_record(config.env, env);

	if (!expanded.ok)
		return { ok: false, error: `env ${expanded.error}` };

	return {
		ok: true,
		value: {
			...common,
			kind: 'stdio',
			command: config.command,
			args: config.args ?? [],
			env: expanded.value,
			cwd: resolve(cwd, config.cwd ?? '.'),
		},
	};
}

const has_authorization = (headers: Record<string, string>) =>
	Object.keys(headers).some(
		(key) => key.toLowerCase() === 'authorization',
	);

function http_server(
	common: Common,
	config: v.InferOutput<typeof http_fields>,
	env: ConfigEnv,
): Made<McpServer> {
	const expanded = expand_record(config.headers, env);

	if (!expanded.ok)
		return { ok: false, error: `headers ${expanded.error}` };
	const headers = expanded.value;
	const authorized = has_authorization(headers);

	if (authorized && config.oauth !== undefined)
		return {
			ok: false,
			error: 'set either an Authorization header or oauth, not both',
		};
	const oauth = config.oauth ?? {};

	if (oauth.clientSecret !== undefined) {
		const secret = expand_env(oauth.clientSecret, env);

		if (!secret.ok)
			return {
				ok: false,
				error: `oauth.clientSecret: ${secret.error}`,
			};
		oauth.clientSecret = secret.value;
	}

	return {
		ok: true,
		value: {
			...common,
			kind: 'http',
			url: config.url,
			headers,
			oauth: authorized ? undefined : oauth,
		},
	};
}

function server_of(
	name: string,
	raw: ExtensionJson,
	source: McpSource,
	cwd: string,
	env: ConfigEnv,
): Made<McpServer> {
	const invalid = (error: string): Made<McpServer> => ({
		ok: false,
		error,
	});

	if (!/^[A-Za-z0-9_-]+$/.test(name))
		return invalid(
			`invalid server name "${name}" (use letters, digits, "_" and "-")`,
		);

	if (!v.is(object_value, raw))
		return invalid(`server "${name}" must be an object`);

	const fields = v.safeParse(server_fields, raw);

	if (!fields.success)
		return invalid(`server "${name}": ${fields.issues[0].message}`);

	const { type, url, command, enabled, timeout, description, lazy } =
		fields.output;

	if (type === 'sse')
		return invalid(
			`server "${name}": legacy SSE transport is not supported; use the streamable HTTP URL`,
		);

	const http =
		typeof url === 'string' &&
		(type === undefined ||
			type === 'http' ||
			type === 'streamable-http');

	const stdio =
		typeof command === 'string' &&
		(type === undefined || type === 'stdio');

	if (!http && !stdio)
		return invalid(
			`server "${name}" needs either "command" (stdio) or "url" (streamable HTTP)`,
		);

	const checked = v.safeParse(http ? http_fields : stdio_fields, raw);

	if (!checked.success)
		return invalid(`server "${name}": ${checked.issues[0].message}`);
	const exposures = v.safeParse(exposure_fields, raw);

	if (!exposures.success)
		return invalid(issue_text(exposures.issues[0]));

	const common: Common = {
		name,
		source,
		enabled: enabled !== false,
		...(lazy !== undefined && { lazy }),
		...(fields.output.protocol && {
			protocol: fields.output.protocol,
		}),
		timeout_ms: timeout === undefined ? undefined : timeout * 1000,
		description,
		exposures: exposures.output,
	};

	return 'command' in checked.output
		? stdio_server(common, checked.output, cwd, env)
		: http_server(common, checked.output, env);
}

export function read_mcp_file(path: string): Made<{
	text: string;
	file: v.InferOutput<typeof mcp_file_schema>;
}> {
	let text: string;

	try {
		text = readFileSync(path, 'utf8');
	} catch (error) {
		return error instanceof Error &&
			'code' in error &&
			error.code === 'ENOENT'
			? { ok: true, value: { text: '', file: { mcpServers: {} } } }
			: {
					ok: false,
					error: `${path}: ${error_text(error)}`,
				};
	}

	let json: ExtensionJson;

	try {
		json = JSON.parse(text);
	} catch (error) {
		return {
			ok: false,
			error: `${path}: ${error_text(error)}`,
		};
	}

	const parsed = v.safeParse(mcp_file_schema, json);

	return parsed.success
		? { ok: true, value: { text, file: parsed.output } }
		: {
				ok: false,
				error: `${path}: expected an object with "mcpServers"`,
			};
}

const override_schema = v.strictObject(override_fields);

const trusted_override_schema = v.strictObject({
	...override_fields,
	exposure: v.optional(v.unknown()),
	toolExposure: v.optional(v.unknown()),
});

const issue_text = (issue: v.BaseIssue<unknown>) =>
	`${v.getDotPath(issue) ?? 'entry'}: ${issue.message}`;

const project_trust =
	'this folder is not trusted to add servers (/trust, docs/trust.md)';

function override_of(
	user: McpServer | undefined,
	raw: ExtensionJson,
	trusted: boolean,
): Made<McpServer> {
	if (!user) return { ok: false, error: project_trust };

	const parsed = v.safeParse(trusted_override_schema, raw);
	const basic = v.is(override_schema, raw);

	if (!parsed.success || (!trusted && !basic))
		return {
			ok: false,
			error: `a project entry may only set enabled and timeout; ${project_trust}`,
		};
	const { enabled, timeout } = parsed.output;
	const exposures = exposures_over(user, parsed.output);

	if (!exposures.ok) return exposures;

	return {
		ok: true,
		value: {
			...user,
			project_override: basic ? 'basic' : 'requires_trust',
			enabled: enabled ?? user.enabled,
			timeout_ms:
				timeout === undefined ? user.timeout_ms : timeout * 1000,
			exposures: exposures.value,
		},
	};
}

function exposures_over(
	user: McpServer,
	entry: v.InferOutput<typeof trusted_override_schema>,
): Made<Exposures> {
	const parsed = v.safeParse(exposure_fields, entry);

	if (!parsed.success)
		return { ok: false, error: issue_text(parsed.issues[0]) };

	return {
		ok: true,
		value: {
			exposure:
				entry.exposure === undefined
					? user.exposures.exposure
					: parsed.output.exposure,
			tool_exposure:
				entry.toolExposure === undefined
					? user.exposures.tool_exposure
					: parsed.output.tool_exposure,
		},
	};
}

export function load_mcp(
	files: McpFiles,
	cwd: string,
	env: ConfigEnv = process.env,
	trusted = false,
): LoadedMcp {
	const servers = new Map<string, McpServer>();
	const problems: string[] = [];
	const untrusted: string[] = [];

	for (const source of ['user', 'project'] as const) {
		const read = read_mcp_file(files[source]);

		if (!read.ok) {
			problems.push(read.error);
			continue;
		}

		for (const [name, raw] of Object.entries(
			read.value.file.mcpServers,
		)) {
			const user = servers.get(name);

			const override =
				source === 'project' &&
				(!trusted || (!!user && v.is(trusted_override_schema, raw)));

			const made = override
				? override_of(user, raw, trusted)
				: server_of(name, raw, source, cwd, env);

			if (made.ok) servers.set(name, made.value);
			else {
				problems.push(`${files[source]}: "${name}": ${made.error}`);

				if (override && !trusted) untrusted.push(name);
			}
		}
	}

	return { servers: [...servers.values()], problems, untrusted };
}
