import type {
	ProviderOptions,
	Sandbox,
	SandboxProvider,
} from '../../contracts.ts';
import { shell_read_file } from '../../transfer.ts';
import { listed_session, session_label } from '../session-label.ts';
import {
	DaytonaError,
	daytona_api,
	daytona_ignored_schema,
	daytona_page_schema,
	daytona_proxy_schema,
	daytona_sandbox_schema,
	is_daytona_missing,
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

const sleep = (ms: number) =>
	new Promise((done) => setTimeout(done, ms));

const sandbox_path = (id: string, action = '') =>
	`/sandbox/${encodeURIComponent(id)}${action}`;

const is_gone = (remote: DaytonaRemote) =>
	remote.state === 'destroyed' || remote.state === 'destroying';

type CreateBody = {
	name: string;
	labels: Record<string, string>;
	autoStopInterval: number;
	snapshot?: string;
	networkBlockAll?: boolean;
	domainAllowList?: string;
};

function create_body(
	name: string,
	options: DaytonaProviderOptions,
): CreateBody {
	const {
		image: snapshot,
		network = 'open',
		auto_stop_minutes = 15,
	} = options;

	const body: CreateBody = {
		name: remote_name(name),
		labels: {
			[daytona_scope_label]: scope,
			[daytona_name_label]: name,
			...session_label(options.session),
		},
		autoStopInterval: auto_stop_minutes,
	};

	if (snapshot) body.snapshot = snapshot;

	if (
		network === 'none' ||
		(network !== 'open' && !network.allow.length)
	)
		body.networkBlockAll = true;
	else if (network !== 'open')
		body.domainAllowList = network.allow.join(',');

	return body;
}

async function find(api: DaytonaApi, name: string) {
	try {
		const found = await api.request(
			'GET',
			sandbox_path(remote_name(name)),
			daytona_sandbox_schema,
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

	for (;;) {
		signal?.throwIfAborted();

		if (current.state === 'started') return current;

		if (current.state === 'error' || current.state === 'build_failed')
			throw new Error(
				`Daytona sandbox ${current.name} failed to start: ${current.errorReason ?? current.state}`,
			);

		if (current.state === 'stopped' || current.state === 'archived')
			await api.request(
				'POST',
				sandbox_path(current.id, '/start'),
				daytona_ignored_schema,
				{ signal },
			);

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

async function remove_remote(api: DaytonaApi, name: string) {
	let last: unknown;

	for (let attempt = 1; attempt <= delete_attempts; attempt++) {
		try {
			const found = await find(api, name);

			if (found)
				await api.request(
					'DELETE',
					sandbox_path(found.id),
					daytona_ignored_schema,
				);

			return;
		} catch (cause) {
			if (is_daytona_missing(cause)) return;
			last = cause;

			if (attempt < delete_attempts) await sleep(attempt * 1000);
		}
	}

	throw last;
}

const verify_at_once = 5;

async function list_names(api: DaytonaApi) {
	const listed: DaytonaRemote[] = [];
	let cursor: string | undefined;

	do {
		const labels = JSON.stringify({ [daytona_scope_label]: scope });
		const query = { labels, cursor };

		const page = await api.request(
			'GET',
			'/sandbox',
			daytona_page_schema,
			{
				query,
			},
		);

		const items = Array.isArray(page) ? page : page.items;

		for (const remote of items)
			if (remote.labels?.[daytona_name_label]) listed.push(remote);

		cursor = Array.isArray(page)
			? undefined
			: (page.nextCursor ?? undefined);
	} while (cursor);

	const names = Array.from<{ name: string; session?: string } | null>(
		{
			length: listed.length,
		},
	).fill(null);

	let next = 0;

	const worker = async () => {
		while (next < listed.length) {
			const at = next++;
			const remote = listed[at];
			const name = remote.labels![daytona_name_label];

			const current = await find(api, name).then(
				(found) => found,
				() => (is_gone(remote) ? null : remote),
			);

			if (current) names[at] = listed_session(name, current.labels);
		}
	};

	await Promise.all(
		Array.from({ length: verify_at_once }, () => worker()),
	);

	return names.filter((entry) => entry !== null);
}

async function toolbox_url(api: DaytonaApi, remote: DaytonaRemote) {
	const proxy =
		remote.toolboxProxyUrl ??
		(
			await api.request(
				'GET',
				sandbox_path(remote.id, '/toolbox-proxy-url'),
				daytona_proxy_schema,
			)
		).url;

	return `${proxy.replace(/\/$/, '')}/${encodeURIComponent(remote.id)}`;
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

function as_sandbox(
	toolbox: Toolbox,
	remote: DaytonaRemote,
	name: string,
	root: string,
): Sandbox {
	const { api, base } = toolbox;

	const sandbox: Sandbox = {
		name,
		root,
		shell: (command, options) =>
			daytona_exec(toolbox, root, command, options),
		read_file: (path, max_bytes, signal) =>
			shell_read_file(sandbox, path, max_bytes, signal),
		upload: async (path, content, signal) => {
			await api.request(
				'POST',
				'/files/upload-v2',
				daytona_ignored_schema,
				{
					base,
					query: { path },
					bytes: content,
					signal,
				},
			);
		},
		download: (path, signal) =>
			api.bytes('GET', '/files/download', {
				base,
				query: { path },
				signal,
			}),
		stop: async () => {
			await api.request(
				'POST',
				sandbox_path(remote.id, '/stop'),
				daytona_ignored_schema,
			);
		},
		destroy: () => remove_remote(api, name),
	};

	return sandbox;
}

export function create_daytona_provider(
	options: DaytonaProviderOptions,
	patient_fetch?: DaytonaFetch,
): SandboxProvider {
	const { poll_ms = 1000 } = options;
	let client: DaytonaApi | undefined;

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

	async function create(name: string, signal?: AbortSignal) {
		try {
			return await api().request(
				'POST',
				'/sandbox',
				daytona_sandbox_schema,
				{
					signal,
					body: create_body(name, options),
				},
			);
		} catch (cause) {
			const existing =
				cause instanceof DaytonaError && cause.status === 409
					? await find(api(), name)
					: null;

			if (!existing) throw cause;

			return existing;
		}
	}

	return {
		id: daytona_id,
		async open(name, signal) {
			const found = await find(api(), name);

			const remote = await until_started(
				api(),
				found ?? (await create(name, signal)),
				poll_ms,
				signal,
			);

			const toolbox = {
				api: api(),
				base: await toolbox_url(api(), remote),
			};

			return as_sandbox(
				toolbox,
				remote,
				name,
				await work_folder(toolbox, name, signal),
			);
		},
		list: async () => list_names(api()),
		exists: async (name) => (await find(api(), name)) !== null,
		remove: async (name) => remove_remote(api(), name),
	};
}
