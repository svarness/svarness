import type {
	ApiKeyCredential,
	Credential,
	CredentialStore,
} from '@svarness/ai';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import * as v from 'valibot';
import {
	AuthFileError,
	replace_private_file,
	secure_auth_file,
} from './auth-file.ts';

const auth_entries = v.record(
	v.string(),
	v.variant('type', [
		v.looseObject({
			type: v.literal('api_key'),
			key: v.optional(v.string()),
			env: v.optional(v.record(v.string(), v.string())),
		}),
		v.looseObject({
			type: v.literal('oauth'),
			access: v.string(),
			refresh: v.string(),
			expires: v.number(),
		}),
	]),
);

function load_credentials(path: string): Map<string, Credential> {
	secure_auth_file(path);
	const text = readFileSync(path, 'utf8').trim();

	try {
		return new Map(
			Object.entries(v.parse(auth_entries, JSON.parse(text || '{}'))),
		);
	} catch {
		throw new AuthFileError(
			`Cannot read credentials from ${path}. Check the file format.`,
		);
	}
}

function expanded_key({ key, env }: ApiKeyCredential) {
	let missing = false;

	const result = key?.replace(
		/\$(\$|!|[A-Za-z_]\w*|\{[A-Za-z_]\w*\})/g,
		(_, token: string) => {
			if (token === '$' || token === '!') return token;
			const name = token.startsWith('{') ? token.slice(1, -1) : token;
			const value = env?.[name] || process.env[name];

			if (!value) missing = true;

			return value ?? '';
		},
	);

	return missing ? undefined : result;
}

async function helper_key(command: string) {
	try {
		const { stdout } = await promisify(execFile)(command, {
			shell: true,
			timeout: 10_000,
		});

		return stdout.trim() || undefined;
	} catch {
		return undefined;
	}
}

async function acquire(path: string, signal?: AbortSignal) {
	const deadline = Date.now() + 30_000;
	let lost: Error | undefined;

	for (let delay = 10; ; delay = Math.min(500, delay * 2)) {
		signal?.throwIfAborted();

		try {
			const release = await lockfile.lock(path, {
				stale: 30_000,
				onCompromised(error) {
					lost = error;
				},
			});

			return {
				release,
				check() {
					if (lost) throw lost;
				},
			};
		} catch (error) {
			if (
				!(
					error instanceof Error &&
					'code' in error &&
					error.code === 'ELOCKED'
				) ||
				Date.now() >= deadline
			)
				throw error;
			await sleep(delay, undefined, { signal });
		}
	}
}

export function file_credentials(path: string) {
	load_credentials(path);
	const pending = new Set<Promise<unknown>>();
	const helpers = new Map<string, Promise<string | undefined>>();

	async function change(
		id: string,
		update?: Parameters<CredentialStore['modify']>[1],
		signal?: AbortSignal,
	) {
		const lock = await acquire(path, signal);

		try {
			signal?.throwIfAborted();
			const values = load_credentials(path);
			const previous = values.get(id);
			const next = await update?.(previous);

			if (update && !next) return previous;

			if (next) values.set(id, next);
			else values.delete(id);
			lock.check();
			replace_private_file(
				path,
				JSON.stringify(Object.fromEntries(values), null, 2),
			);
			helpers.clear();

			return next;
		} finally {
			await lock.release();
		}
	}

	async function track<T>(work: Promise<T>) {
		pending.add(work);

		try {
			return await work;
		} finally {
			pending.delete(work);
		}
	}

	const store: CredentialStore = {
		async read(id, options) {
			options?.signal?.throwIfAborted();
			const value = load_credentials(path).get(id);

			if (value?.type !== 'api_key' || !value.key) return value;

			if (!value.key.startsWith('!'))
				return { ...value, key: expanded_key(value) };

			const key =
				helpers.get(value.key) ?? helper_key(value.key.slice(1));

			helpers.set(value.key, key);

			return { ...value, key: await key };
		},
		async list(options) {
			options?.signal?.throwIfAborted();

			return Array.from(load_credentials(path), ([id, { type }]) => ({
				providerId: id,
				type,
			}));
		},
		modify: (id, update, options) =>
			track(change(id, update, options?.signal)),
		async delete(id, options) {
			await track(change(id, undefined, options?.signal));
		},
	};

	return {
		store,
		async settle() {
			await Promise.allSettled(pending);
		},
	};
}
