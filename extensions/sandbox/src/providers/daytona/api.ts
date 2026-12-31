import * as v from 'valibot';

export const daytona_sandbox_schema = v.object({
	id: v.string(),
	name: v.string(),
	status: v.optional(v.nullable(v.string())),
	error: v.optional(v.nullable(v.string())),
	last_error: v.optional(v.nullable(v.string())),
	labels: v.optional(v.nullable(v.record(v.string(), v.string()))),
	toolbox_proxy_url: v.optional(v.nullable(v.string())),
	access_token: v.optional(v.nullable(v.string())),
	access_token_expires_at: v.optional(v.nullable(v.string())),
});

export type DaytonaRemote = v.InferOutput<
	typeof daytona_sandbox_schema
>;

export const daytona_page_schema = v.object({
	sandboxes: v.array(daytona_sandbox_schema),
	next_cursor: v.optional(v.nullable(v.string())),
});

export const daytona_access_token_schema = v.object({
	access_token: v.string(),
	expires_at: v.optional(v.nullable(v.string())),
});

export const daytona_log_frame_schema = v.object({
	cursor: v.string(),
	channel: v.string(),
	data: v.string(),
	timestamp: v.optional(v.number()),
});

export const daytona_logs_schema = v.object({
	frames: v.array(daytona_log_frame_schema),
	nextCursor: v.string(),
	truncatedHead: v.optional(v.boolean()),
	eof: v.boolean(),
});

export const daytona_process_schema = v.object({
	id: v.string(),
	state: v.string(),
	exitCode: v.optional(v.nullable(v.number())),
	signal: v.optional(v.nullable(v.string())),
	reason: v.optional(v.nullable(v.string())),
	logs: v.optional(v.nullable(daytona_logs_schema)),
});

export const daytona_exit_result_schema = v.object({
	exitCode: v.optional(v.nullable(v.number())),
	signal: v.optional(v.nullable(v.string())),
	reason: v.optional(v.nullable(v.string())),
});

export const daytona_ignored_schema = v.unknown();

const failure_schema = v.object({
	message: v.optional(v.string()),
	error: v.optional(v.string()),
	code: v.optional(v.string()),
});

export type DaytonaFetch = (
	url: URL,
	init: RequestInit,
) => Promise<Response>;

export type DaytonaRequestOptions = {
	body?: object;
	form?: FormData;
	query?: Record<string, string | undefined>;
	signal?: AbortSignal;
	base?: string;
	bearer?: string;
	no_idle_timeout?: boolean;
	redact?: readonly string[];
};

export type DaytonaApi = {
	request<Schema extends v.GenericSchema>(
		method: string,
		path: string,
		schema: Schema,
		options?: DaytonaRequestOptions,
	): Promise<v.InferOutput<Schema>>;
	bytes(
		method: string,
		path: string,
		options?: DaytonaRequestOptions,
	): Promise<Uint8Array>;
};

export class DaytonaError extends Error {
	readonly status: number;
	readonly code?: string;

	constructor(message: string, status: number, code?: string) {
		super(message);
		this.name = 'DaytonaError';
		this.status = status;
		this.code = code;
	}
}

export const is_daytona_missing = (cause: unknown) =>
	cause instanceof DaytonaError && cause.status === 404;

export const strict_uri_encode = (value: string) =>
	encodeURIComponent(value).replace(
		/[!'()*]/g,
		(char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
	);

const default_api_url = 'https://api.daytona.com';

async function failure_detail(response: Response) {
	const text = await response.text().catch(() => '');
	let parsed: unknown;

	try {
		parsed = JSON.parse(text);
	} catch {}

	const failure = v.safeParse(failure_schema, parsed);

	if (failure.success) {
		const message =
			failure.output.message?.trim() ||
			failure.output.error?.trim() ||
			text.slice(0, 500);

		return { message, code: failure.output.code };
	}

	return { message: text.slice(0, 500), code: undefined };
}

function request_init(
	method: string,
	token: string,
	options: DaytonaRequestOptions,
) {
	const headers = new Headers({ Authorization: `Bearer ${token}` });

	const init: RequestInit = {
		method,
		headers,
		signal: options.signal,
	};

	if (options.form) {
		init.body = options.form;
	} else if (options.body) {
		headers.set('Content-Type', 'application/json');
		init.body = JSON.stringify(options.body);
	}

	return init;
}

export function daytona_api(options: {
	api_key: string;
	api_url?: string;
	fetch?: DaytonaFetch;
	patient_fetch?: DaytonaFetch;
}): DaytonaApi {
	const { api_key, fetch: send = fetch } = options;

	const patient = options.patient_fetch ?? options.fetch;

	const api_url = (options.api_url ?? default_api_url).replace(
		/\/+$/,
		'',
	);

	const scrub = (
		text: string,
		bearer?: string,
		redact?: readonly string[],
	) => {
		let cleaned = text.replaceAll(api_key, '[key]');

		if (bearer) cleaned = cleaned.replaceAll(bearer, '[token]');

		for (const secret of redact ?? [])
			if (secret) cleaned = cleaned.replaceAll(secret, '[redacted]');

		return cleaned;
	};

	async function call(
		method: string,
		path: string,
		request: DaytonaRequestOptions,
	) {
		const url = new URL(`${request.base ?? api_url}${path}`);

		for (const [key, value] of Object.entries(request.query ?? {}))
			if (value !== undefined) url.searchParams.set(key, value);

		const sender = request.no_idle_timeout ? patient : send;

		if (!sender)
			throw new Error('Daytona commands need fetch_no_idle_timeout.');

		const token = request.bearer ?? api_key;

		const response = await sender(
			url,
			request_init(method, token, request),
		);

		if (response.ok) return response;

		const detail = await failure_detail(response);

		const reason =
			response.status === 401 && !request.bearer
				? 'the API key was refused'
				: scrub(detail.message, request.bearer, request.redact) ||
					(response.status === 401
						? 'the sandbox access token was refused'
						: '');

		throw new DaytonaError(
			`Daytona ${method} ${path} failed (${response.status}): ${reason}`,
			response.status,
			detail.code,
		);
	}

	return {
		async request(method, path, schema, request = {}) {
			const text = await (await call(method, path, request)).text();

			const parsed = v.safeParse(
				schema,
				text ? JSON.parse(text) : undefined,
			);

			if (!parsed.success)
				throw new Error(
					`Daytona ${method} ${path} sent a reply svarness cannot read: ${v.summarize(parsed.issues)}`,
				);

			return parsed.output;
		},
		async bytes(method, path, request = {}) {
			const response = await call(method, path, request);

			return new Uint8Array(await response.arrayBuffer());
		},
	};
}
