import { existsSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import type { ExtensionPrivateFile } from 'svarness';
import * as v from 'valibot';
import { oauth_state_schema } from './state.ts';

export type McpOAuthState = v.InferOutput<typeof oauth_state_schema>;

export type McpOAuthServerStore = ReturnType<typeof mcp_oauth_store>;

export class McpRefreshLockBusyError extends Error {
	constructor() {
		super("Another process is refreshing the MCP server's tokens");
		this.name = 'McpRefreshLockBusyError';
	}
}

const key_of = (server: string, url: string) => `${server} ${url}`;

function is_object(value: unknown): value is Record<string, unknown> {
	return (
		value !== null &&
		typeof value === 'object' &&
		!Array.isArray(value)
	);
}

// A broken sign-in must not hide or erase other entries.
function stored_sign_ins(text: string) {
	const parsed = v.safeParse(v.pipe(v.string(), v.parseJson()), text);

	if (!parsed.success || !is_object(parsed.output)) return;
	const { servers = {}, ...metadata } = parsed.output;

	if (is_object(servers)) return { ...metadata, servers };
}

function update_sign_in(
	file: ExtensionPrivateFile,
	key: string,
	state?: McpOAuthState,
) {
	let changed = false;

	function change(text: string) {
		const data = stored_sign_ins(text);

		if (!data) throw new Error('Invalid MCP sign-in file.');

		if (state) data.servers[key] = state;
		else {
			if (!Object.hasOwn(data.servers, key)) return text;
			delete data.servers[key];
		}

		changed = true;

		return JSON.stringify(data, null, '\t') + '\n';
	}

	file.update(change);

	return changed;
}

const lock_wait_ms = 10_000;
const lock_stale_ms = 60_000;
const lock_poll_ms = 50;

function take_lock(lock: string) {
	try {
		writeFileSync(lock, String(process.pid), {
			flag: 'wx',
			mode: 0o600,
		});

		return true;
	} catch (error) {
		if (
			!(error instanceof Error && 'code' in error) ||
			error.code !== 'EEXIST'
		)
			throw error;
	}

	try {
		if (Date.now() - statSync(lock).mtimeMs > lock_stale_ms)
			rmSync(lock, { force: true });
	} catch {}

	return false;
}

async function with_lock<T>(
	file: ExtensionPrivateFile,
	fn: () => Promise<T>,
) {
	const lock = `${file.path}.lock`;
	const until = Date.now() + lock_wait_ms;

	file.read();

	while (!take_lock(lock)) {
		if (Date.now() > until) throw new McpRefreshLockBusyError();
		await sleep(lock_poll_ms);
	}

	try {
		return await fn();
	} finally {
		rmSync(lock, { force: true });
	}
}

export function mcp_oauth_store(
	file: ExtensionPrivateFile,
	server: string,
	url: string,
) {
	const key = key_of(server, url);

	return {
		load() {
			if (!existsSync(file.path)) return;
			const state = stored_sign_ins(file.read())?.servers[key];

			if (
				v.is(oauth_state_schema, state) &&
				new URL(state.serverUrl).href === URL.parse(url)?.href
			)
				return state;
		},
		save(state: McpOAuthState) {
			update_sign_in(file, key, state);
		},
		with_refresh_lock: <T>(fn: () => Promise<T>) =>
			with_lock(file, fn),
	};
}

export async function forget_mcp_sign_in(
	file: ExtensionPrivateFile,
	server: string,
	url: string,
) {
	if (!existsSync(file.path)) return false;

	// Wait for any in-flight rotation before deleting its result.
	return with_lock(file, async () =>
		update_sign_in(file, key_of(server, url)),
	);
}
