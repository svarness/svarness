import type { ExtensionSecrets } from 'svarness';

export type SandboxKeys = Readonly<Record<string, string>>;

/**
 * Provider keys live in the host's extension secrets, named by provider
 * id. The store is async but the plan, status and probes read keys
 * synchronously, so `load` copies the keys into memory and `save` and
 * `forget` keep that copy current.
 */
export class SandboxKeyStore {
	readonly #secrets: ExtensionSecrets;
	#keys: SandboxKeys = {};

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
}
