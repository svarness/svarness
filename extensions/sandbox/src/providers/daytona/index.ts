import type {
	ProviderOptions,
	Sandbox,
	SandboxProvider,
} from '../../contracts.ts';
import { shell_read_file } from '../../transfer.ts';
import { listed_session, session_label } from '../session-label.ts';
import {
	DaytonaError,
	daytona_access_token_schema,
	daytona_api,
	daytona_ignored_schema,
	daytona_page_schema,
	daytona_sandbox_schema,
	is_daytona_missing,
	strict_uri_encode,
	type DaytonaApi,
	type DaytonaFetch,
	type DaytonaRemote,
} from './api.ts';
import { daytona_id } from './entry.ts';
import { daytona_exec, type Toolbox } from './exec.ts';

export type DaytonaProviderOptions = ProviderOptions & {
	api_url?: string;
	auto_stop_minutes?: number;
	fetch?: DaytonaFetch;
	poll_ms?: number;
};

const daytona_scope_label = 'svarness.scope';

const daytona_name_label = 'svarness.name';
const scope = 'svarness';

const remote_name = (name: string) => `svarness-${name}`;

const start_timeout_ms = 10 * 60 * 1000;
const delete_attempts = 3;
const token_refresh_lead_ms = 60_000;
const verify_at_once = 5;

const sleep = (ms: number) =>
	new Promise((done) => setTimeout(done, ms));

const sandbox_path = (id: string, action = '') =>
	`/sandboxes/${strict_uri_encode(id)}${action}`;

const is_gone = (remote: DaytonaRemote) =>
	remote.status === 'deleted' || remote.status === 'deleting';

type CreateBody = {
	name: string;
	labels: Record<string, string>;
	persistent: boolean;
	lifecycle_policy: {
		idle_expiry_seconds: number;
		on_idle_timeout?: 'stop';
	};
	image?: string;
	secrets?: string[];
	network_policy?: {
		block_all: boolean;
		allow_domains?: string[];
	};
};

function create_body(
	name: string,
	options: DaytonaProviderOptions,
): CreateBody {
	const { image, network = 'open', auto_stop_minutes = 15 } = options;

	const body: CreateBody = {
		name: remote_name(name),
		labels: {
			[daytona_scope_label]: scope,
			[daytona_name_label]: name,
			...session_label(options.session),
		},
		persistent: true,
		lifecycle_policy:
			auto_stop_minutes > 0
				? {
						idle_expiry_seconds: Math.max(
							60,
							Math.round(auto_stop_minutes * 60),
						),
						on_idle_timeout: 'stop',
					}
				: { idle_expiry_seconds: -1 },
	};

	if (image) body.image = image;

	if (options.secrets?.length) body.secrets = [...options.secrets];

	if (
		network === 'none' ||
		(network !== 'open' && !network.allow.length)
	)
		body.network_policy = { block_all: true };
	else if (network !== 'open')
		body.network_policy = {
			block_all: true,
			allow_domains: [...network.allow],
		};

	return body;
}

const is_search_unconfigured = (cause: unknown) =>
	cause instanceof DaytonaError && cause.status === 501;

const matches_labels = (
	remote: DaytonaRemote,
	wanted: Record<string, string>,
) =>
	Object.entries(wanted).every(
		([key, value]) => remote.labels?.[key] === value,
	);

async function search_by_labels(
	api: DaytonaApi,
	wanted: Record<string, string>,
	signal?: AbortSignal,
): Promise<DaytonaRemote[]> {
	const found: DaytonaRemote[] = [];
	const labels = JSON.stringify(wanted);
	let cursor: string | undefined;
	let fallback = false;

	const fetch_page = async () => {
		if (!fallback) {
			try {
				return await api.request(
					'GET',
					'/sandboxes/search',
					daytona_page_schema,
					{ query: { labels, limit: '100', cursor }, signal },
				);
			} catch (cause) {
				if (!is_search_unconfigured(cause) || cursor !== undefined)
					throw cause;

				fallback = true;
			}
		}

		return api.request('GET', '/sandboxes', daytona_page_schema, {
			query: { limit: '100', cursor },
			signal,
		});
	};

	do {
		const page = await fetch_page();

		for (const remote of page.sandboxes)
			if (matches_labels(remote, wanted)) found.push(remote);

		cursor = page.next_cursor ?? undefined;
	} while (cursor);

	return found;
}

async function get_by_id(
	api: DaytonaApi,
	id: string,
	signal?: AbortSignal,
) {
	try {
		const found = await api.request(
			'GET',
			sandbox_path(id),
			daytona_sandbox_schema,
			{ signal },
		);

		return is_gone(found) ? null : found;
	} catch (cause) {
		if (is_daytona_missing(cause)) return null;
		throw cause;
	}
}

async function until_started(
	api: DaytonaApi,
	remote: DaytonaRemote,
	poll_ms: number,
	signal?: AbortSignal,
) {
	const deadline = Date.now() + start_timeout_ms;
	let current = remote;
	let woke = false;

	for (;;) {
		signal?.throwIfAborted();

		if (current.status === 'running') return current;

		if (current.status === 'failed' || current.status === 'lost')
			throw new Error(
				`Daytona sandbox ${current.name} failed to start: ${current.error ?? current.last_error ?? current.status}`,
			);

		if (is_gone(current))
			throw new Error(
				`Daytona sandbox ${current.name} was deleted before starting.`,
			);

		if (current.status === 'stopped' || current.status === 'paused') {
			if (woke && current.last_error)
				throw new Error(
					`Daytona sandbox ${current.name} failed to start: ${current.last_error}`,
				);

			if (!woke) {
				const action =
					current.status === 'paused' ? '/resume' : '/start';

				await api.request(
					'POST',
					sandbox_path(current.id, action),
					daytona_ignored_schema,
					{ signal },
				);
				woke = true;
			}
		}

		if (Date.now() > deadline)
			throw new Error(
				`Daytona sandbox ${current.name} did not start within ${start_timeout_ms / 60_000} minutes.`,
			);

		await sleep(poll_ms);
		current = await api.request(
			'GET',
			sandbox_path(current.id),
			daytona_sandbox_schema,
			{ signal },
		);
	}
}

function parse_expiry_ms(value: string | null | undefined) {
	if (!value) return undefined;

	const parsed = Date.parse(value);

	return Number.isNaN(parsed) ? undefined : parsed;
}

function scope_toolbox_url(proxy_url: string, sandbox_id: string) {
	const trimmed = proxy_url.replace(/\/+$/, '');
	const encoded = strict_uri_encode(sandbox_id);

	if (
		trimmed.includes('{sandboxId}') ||
		trimmed.includes('{sandbox_id}')
	)
		return trimmed
			.replaceAll('{sandboxId}', encoded)
			.replaceAll('{sandbox_id}', encoded);

	return `${trimmed}/${encoded}`;
}

async function resolve_toolbox_url(
	api: DaytonaApi,
	remote: DaytonaRemote,
	signal?: AbortSignal,
) {
	const proxy_url =
		remote.toolbox_proxy_url ??
		(
			await api.request(
				'GET',
				sandbox_path(remote.id),
				daytona_sandbox_schema,
				{ signal },
			)
		).toolbox_proxy_url;

	if (!proxy_url)
		throw new Error(
			`Daytona sandbox ${remote.name} has no toolbox URL.`,
		);

	return scope_toolbox_url(proxy_url, remote.id);
}

function create_toolbox(
	api: DaytonaApi,
	sandbox_id: string,
	base: string,
	initial?: { token?: string | null; expires_at?: string | null },
): Toolbox {
	let token = initial?.token || undefined;
	let expires_at_ms = token
		? parse_expiry_ms(initial?.expires_at)
		: undefined;
	let minting: Promise<string> | undefined;

	const is_fresh = () =>
		Boolean(token) &&
		(expires_at_ms === undefined ||
			expires_at_ms - Date.now() > token_refresh_lead_ms);

	const still_valid = () =>
		Boolean(token) &&
		expires_at_ms !== undefined &&
		expires_at_ms > Date.now();

	const mint = async (
		failed_token: string | undefined,
		signal?: AbortSignal,
	) => {
		if (failed_token === undefined) {
			if (is_fresh() && token) return token;
		} else if (token && token !== failed_token && is_fresh()) {
			return token;
		}

		minting ??= api
			.request(
				'POST',
				sandbox_path(sandbox_id, '/access-token'),
				daytona_access_token_schema,
				{ body: {}, signal },
			)
			.then((minted) => {
				token = minted.access_token;
				expires_at_ms = parse_expiry_ms(minted.expires_at);

				return minted.access_token;
			})
			.finally(() => {
				minting = undefined;
			});

		return minting;
	};

	const bearer = async (signal?: AbortSignal) => {
		if (is_fresh() && token) return token;

		try {
			return await mint(undefined, signal);
		} catch (cause) {
			if (still_valid() && token) return token;
			throw cause;
		}
	};

	const with_token = async <T>(
		signal: AbortSignal | undefined,
		run: (access_token: string) => Promise<T>,
	) => {
		const active = await bearer(signal);

		try {
			return await run(active);
		} catch (cause) {
			if (!(cause instanceof DaytonaError) || cause.status !== 401)
				throw cause;

			let refreshed: string;

			try {
				refreshed = await mint(active, signal);
			} catch (mint_cause) {
				if (
					mint_cause instanceof DaytonaError &&
					mint_cause.status === 403
				)
					throw mint_cause;
				throw cause;
			}

			return run(refreshed);
		}
	};

	return {
		base,
		request: (method, path, schema, options = {}) =>
			with_token(options.signal, (access_token) =>
				api.request(method, path, schema, {
					...options,
					base,
					bearer: access_token,
				}),
			),
		bytes: (method, path, options = {}) =>
			with_token(options.signal, (access_token) =>
				api.bytes(method, path, {
					...options,
					base,
					bearer: access_token,
				}),
			),
	};
}

async function work_folder(
	toolbox: Toolbox,
	name: string,
	signal?: AbortSignal,
) {
	const made = await daytona_exec(
		toolbox,
		undefined,
		'mkdir -p "$HOME/work" && cd "$HOME/work" && pwd -P',
		{ signal, timeout_ms: 60_000 },
	);

	const root = made.stdout.trim();

	if (made.exit_code !== 0 || !root.startsWith('/'))
		throw new Error(
			`Daytona sandbox ${name} has no work folder: ${made.stderr.trim()}`,
		);

	return root;
}

export function create_daytona_provider(
	options: DaytonaProviderOptions,
	patient_fetch?: DaytonaFetch,
): SandboxProvider {
	const { poll_ms = 1000 } = options;
	let client: DaytonaApi | undefined;
	const known_ids = new Map<string, string>();

	const api = () => {
		if (!options.key)
			throw new Error(
				'Daytona needs an API key from its dashboard: /sandbox key daytona.',
			);

		client ??= daytona_api({
			api_key: options.key,
			api_url: options.api_url,
			fetch: options.fetch,
			patient_fetch,
		});

		return client;
	};

	async function find(name: string, signal?: AbortSignal) {
		const known_id = known_ids.get(name);

		if (known_id) {
			const direct = await get_by_id(api(), known_id, signal);

			if (direct) return direct;

			known_ids.delete(name);
		}

		const matches = await search_by_labels(
			api(),
			{
				[daytona_scope_label]: scope,
				[daytona_name_label]: name,
			},
			signal,
		);

		for (const candidate of matches) {
			if (is_gone(candidate)) continue;

			const verified = await get_by_id(api(), candidate.id, signal);

			if (verified) {
				known_ids.set(name, verified.id);

				return verified;
			}
		}

		return null;
	}

	async function delete_by_id(id: string, name: string) {
		const client = api();
		let last: unknown;

		for (let attempt = 1; attempt <= delete_attempts; attempt++) {
			try {
				await client.request(
					'DELETE',
					sandbox_path(id),
					daytona_ignored_schema,
				);

				if (known_ids.get(name) === id) known_ids.delete(name);

				return;
			} catch (cause) {
				if (is_daytona_missing(cause)) {
					if (known_ids.get(name) === id) known_ids.delete(name);

					return;
				}

				last = cause;

				if (attempt < delete_attempts) await sleep(attempt * 1000);
			}
		}

		throw last;
	}

	async function remove_remote(name: string) {
		const client = api();
		let last: unknown;

		for (let attempt = 1; attempt <= delete_attempts; attempt++) {
			try {
				const found = await find(name);

				if (found) {
					await client.request(
						'DELETE',
						sandbox_path(found.id),
						daytona_ignored_schema,
					);

					if (known_ids.get(name) === found.id)
						known_ids.delete(name);
				}

				return;
			} catch (cause) {
				if (is_daytona_missing(cause)) {
					known_ids.delete(name);

					return;
				}

				last = cause;

				if (attempt < delete_attempts) await sleep(attempt * 1000);
			}
		}

		throw last;
	}

	async function list_names() {
		const listed = (
			await search_by_labels(api(), {
				[daytona_scope_label]: scope,
			})
		).filter((remote) =>
			Boolean(remote.labels?.[daytona_name_label]),
		);

		const names = Array.from<{
			name: string;
			session?: string;
		} | null>({
			length: listed.length,
		}).fill(null);

		let next = 0;

		const worker = async () => {
			while (next < listed.length) {
				const at = next++;
				const remote = listed[at];
				const name = remote.labels![daytona_name_label];

				const current = await get_by_id(api(), remote.id).then(
					(found) => found,
					() => (is_gone(remote) ? null : remote),
				);

				if (current) {
					known_ids.set(name, current.id);
					names[at] = listed_session(name, current.labels);
				}
			}
		};

		await Promise.all(
			Array.from({ length: verify_at_once }, () => worker()),
		);

		const seen = new Set<string>();
		const unique: { name: string; session?: string }[] = [];

		for (const entry of names) {
			if (entry === null || seen.has(entry.name)) continue;

			seen.add(entry.name);
			unique.push(entry);
		}

		return unique;
	}

	async function create(name: string, signal?: AbortSignal) {
		try {
			const created = await api().request(
				'POST',
				'/sandboxes',
				daytona_sandbox_schema,
				{
					signal,
					body: create_body(name, options),
				},
			);

			known_ids.set(name, created.id);

			return created;
		} catch (cause) {
			const existing =
				cause instanceof DaytonaError && cause.status === 409
					? await find(name, signal)
					: null;

			if (!existing) throw cause;

			return existing;
		}
	}

	function as_sandbox(
		toolbox: Toolbox,
		remote: DaytonaRemote,
		name: string,
		root: string,
	): Sandbox {
		const sandbox: Sandbox = {
			name,
			root,
			shell: (command, shell_options) =>
				daytona_exec(toolbox, root, command, shell_options),
			read_file: (path, max_bytes, signal) =>
				shell_read_file(sandbox, path, max_bytes, signal),
			upload: async (path, content, signal) => {
				const form = new FormData();

				form.append('path', path);
				form.append(
					'file',
					new Blob([new Uint8Array(content)], {
						type: 'application/octet-stream',
					}),
					path.split('/').pop() || 'file',
				);

				await toolbox.request(
					'POST',
					'/files/upload',
					daytona_ignored_schema,
					{
						query: { path },
						form,
						signal,
					},
				);
			},
			download: (path, signal) =>
				toolbox.bytes('GET', '/files/download', {
					query: { path },
					signal,
				}),
			auto_stop_on_exit: async (pid, signal) => {
				await api().request(
					'POST',
					sandbox_path(remote.id, '/process-exit-action'),
					daytona_ignored_schema,
					{
						body: { pid, action: 'stop' },
						signal,
					},
				);
			},
			stop: async () => {
				await api().request(
					'POST',
					sandbox_path(remote.id, '/stop'),
					daytona_ignored_schema,
				);
			},
			destroy: () => delete_by_id(remote.id, name),
		};

		return sandbox;
	}

	return {
		id: daytona_id,
		async open(name, signal) {
			const initial =
				(await find(name, signal)) ?? (await create(name, signal));

			const initial_token = initial.access_token;
			const initial_expires_at = initial.access_token_expires_at;

			const remote = await until_started(
				api(),
				initial,
				poll_ms,
				signal,
			);

			const base = await resolve_toolbox_url(api(), remote, signal);

			const toolbox = create_toolbox(api(), remote.id, base, {
				token: initial_token,
				expires_at: initial_expires_at,
			});

			return as_sandbox(
				toolbox,
				remote,
				name,
				await work_folder(toolbox, name, signal),
			);
		},
		list: async () => list_names(),
		exists: async (name) => (await find(name)) !== null,
		remove: async (name) => remove_remote(name),
	};
}
