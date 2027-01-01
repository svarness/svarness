import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { ExtensionSecrets } from 'svarness';
import * as v from 'valibot';

export type SandboxKeys = Readonly<Record<string, string>>;

export const env_var_name = /^[A-Za-z_][A-Za-z0-9_]*$/;

const job_secret_prefix = 'job:';

const job_secret_names_schema = v.array(
	v.pipe(v.string(), v.regex(env_var_name)),
);

export const job_secrets_index_path = (config_dir: string) =>
	join(config_dir, 'sandbox-secrets.json');

async function read_secret_names(path: string): Promise<string[]> {
	let text: string;

	try {
		text = await readFile(path, 'utf8');
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT')
			return [];
		throw cause;
	}

	try {
		const parsed = v.safeParse(
			job_secret_names_schema,
			JSON.parse(text),
		);

		if (!parsed.success) return [];

		return [...new Set(parsed.output)].sort();
	} catch {
		return [];
	}
}

async function write_secret_names(
	path: string,
	names: readonly string[],
): Promise<void> {
	// Parse through schema so only valid env var names (never values) are persisted.
	const clean = v.parse(
		job_secret_names_schema,
		[...new Set(names)].sort(),
	);

	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

	await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, {
		mode: 0o600,
	});
	await rename(tmp, path);
}

/**
 * Provider keys and detached job secrets live in the host's extension
 * secrets (provider keys by provider id, job secrets under `job:<NAME>`).
 * The store is async but the plan, status, probes and job runner read
 * synchronously, so load methods copy them into memory and save/forget
 * keep that copy current. Job secret names (never values) are indexed in
 * `sandbox-secrets.json` because `ExtensionSecrets` has no list method.
 */
export class SandboxKeyStore {
	readonly #secrets: ExtensionSecrets;
	#keys: SandboxKeys = {};
	#job_secrets: SandboxKeys = {};

	constructor(secrets: ExtensionSecrets) {
		this.#secrets = secrets;
	}

	get keys(): SandboxKeys {
		return this.#keys;
	}

	async load(ids: readonly string[]) {
		const found = await Promise.all(
			ids.map(async (id) => [id, await this.#secrets.get(id)]),
		);

		this.#keys = Object.fromEntries(
			found.filter(
				(entry): entry is [string, string] => entry[1] !== undefined,
			),
		);
	}

	async save(id: string, key: string) {
		await this.#secrets.set(id, key);
		this.#keys = { ...this.#keys, [id]: key };
	}

	/** Whether a key was stored. */
	async forget(id: string) {
		const stored = (await this.#secrets.get(id)) !== undefined;

		await this.#secrets.delete(id);

		const { [id]: _, ...rest } = this.#keys;

		this.#keys = rest;

		return stored;
	}

	job_secret_names(): readonly string[] {
		return Object.keys(this.#job_secrets).sort();
	}

	job_secret(name: string): string | undefined {
		return Object.hasOwn(this.#job_secrets, name)
			? this.#job_secrets[name]
			: undefined;
	}

	async load_job_secrets(index_path: string) {
		const names = await read_secret_names(index_path);

		const found = await Promise.all(
			names.map(async (name) => [
				name,
				await this.#secrets.get(`${job_secret_prefix}${name}`),
			]),
		);

		const valid = found.filter(
			(entry): entry is [string, string] => entry[1] !== undefined,
		);

		this.#job_secrets = Object.fromEntries(valid);

		if (valid.length !== names.length)
			await write_secret_names(
				index_path,
				valid.map(([name]) => name),
			);
	}

	async save_job_secret(
		index_path: string,
		name: string,
		value: string,
	) {
		if (!env_var_name.test(name))
			throw new Error(
				`Invalid secret name "${name}". Use an environment variable name (e.g. FIREWORKS_API_KEY).`,
			);

		if (!value) throw new Error(`${name} needs a value.`);

		await this.#secrets.set(`${job_secret_prefix}${name}`, value);

		const next_names = [
			...new Set([...this.job_secret_names(), name]),
		];

		await write_secret_names(index_path, next_names);
		this.#job_secrets = { ...this.#job_secrets, [name]: value };
	}

	/** Whether a job secret was stored. */
	async forget_job_secret(index_path: string, name: string) {
		const secret_key = `${job_secret_prefix}${name}`;
		const stored =
			(await this.#secrets.get(secret_key)) !== undefined;

		await this.#secrets.delete(secret_key);

		const had = Object.hasOwn(this.#job_secrets, name);
		const { [name]: _, ...rest } = this.#job_secrets;

		this.#job_secrets = rest;

		if (had)
			await write_secret_names(index_path, this.job_secret_names());

		return stored || had;
	}
}
