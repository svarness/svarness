import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { HarnessApi } from 'svarness';
import {
	LspClient,
	StartError,
	type ClientOptions,
	type LspClientLike,
} from './client.ts';
import {
	language_id_of,
	language_of,
	server_for,
	workspace_file,
	workspace_root,
} from './servers.ts';

type Use<T> =
	| { ok: true; value: T }
	| {
			ok: false;
			message: string;
			quiet: boolean;
			unavailable?: string;
	  };

type Failure = { message: string; told: boolean };

type SessionOptions = {
	cwd: string;
	trusted?: () => boolean;
	helpers: Pick<HarnessApi['helpers'], 'error_text'>;
	create_client?: (options: ClientOptions) => LspClientLike;
	read_file?: (path: string) => Promise<string>;
};

const kept_env = new Set([
	'PATH',
	'HOME',
	'USER',
	'LOGNAME',
	'SHELL',
	'LANG',
	'TERM',
	'TMPDIR',
	'TEMP',
	'TMP',
]);

const server_env = (source: NodeJS.ProcessEnv = process.env) =>
	Object.fromEntries(
		Object.entries(source).filter(
			([key]) => kept_env.has(key) || key.startsWith('LC_'),
		),
	);

export class LspSession {
	readonly cwd: string;
	readonly #error_text;
	readonly #trusted;
	readonly #create: (options: ClientOptions) => LspClientLike;
	readonly #read: (path: string) => Promise<string>;
	readonly #clients = new Map<string, Promise<LspClientLike>>();
	readonly #failures = new Map<string, Failure>();

	constructor(options: SessionOptions) {
		this.cwd = resolve(options.cwd);
		this.#trusted = options.trusted;
		this.#error_text = options.helpers.error_text;
		this.#create = options.create_client ?? ((o) => new LspClient(o));
		this.#read =
			options.read_file ?? ((path) => readFile(path, 'utf8'));
	}

	resolve(file: string) {
		if (file === '~' || file.startsWith('~/'))
			return resolve(homedir() + file.slice(1));

		return resolve(this.cwd, file);
	}

	handles(file: string) {
		const path = this.resolve(file);

		return !!language_of(path) && workspace_file(path, this.cwd);
	}

	async use<T>(
		file: string,
		run: (
			client: LspClientLike,
			uri: string,
			path: string,
		) => Promise<T>,
	): Promise<Use<T>> {
		const path = this.resolve(file);
		const language = language_of(path);

		if (!language)
			return fail(`No language server is set up for ${path}.`);
		const root = workspace_root(path, this.cwd);
		const key = `${language}\0${root}`;
		const failure = this.#failures.get(key);

		if (failure) return this.#again(language, failure);

		try {
			const client = await this.#client(key, language, root);
			const text = await this.#read(path);
			const uri = pathToFileURL(path).href;

			client.open(uri, text);

			return { ok: true, value: await run(client, uri, path) };
		} catch (error) {
			const failed = this.#failures.get(key);

			return failed
				? this.#again(language, failed)
				: fail(
						`${language} language server request failed for ${path}: ${this.#error_text(error)}`,
					);
		}
	}

	#again(language: string, failure: Failure): Use<never> {
		const told = failure.told;

		failure.told = true;

		return {
			ok: false,
			quiet: told,
			unavailable: failure.message,
			message: told
				? `The ${language} language server is unavailable (reported earlier).`
				: failure.message,
		};
	}

	async #start(options: ClientOptions) {
		const client = this.#create(options);
		await client.start();

		return client;
	}

	#client(key: string, language: string, root: string) {
		const existing = this.#clients.get(key);

		if (existing) return existing;

		const server = server_for(
			language,
			root,
			this.#trusted?.() ? this.cwd : undefined,
		)!;

		const started = this.#start({
			command: server.command,
			args: server.args,
			root_uri: pathToFileURL(root).href,
			language_id: language_id_of,
			env: server_env(),
			on_close: () => {
				if (this.#clients.get(key) === started)
					this.#clients.delete(key);
			},
		}).catch((error) => {
			this.#clients.delete(key);

			const why =
				error instanceof StartError && error.code === 'ENOENT'
					? `${server.command} was not found on PATH`
					: this.#error_text(error);

			this.#failures.set(key, {
				told: false,
				message: `The ${language} language server is unavailable: ${why}. ${server.install_hint} Not retried this session.`,
			});
			throw error;
		});

		this.#clients.set(key, started);

		return started;
	}

	async stop() {
		const started = [...this.#clients.values()];

		this.#clients.clear();
		await Promise.allSettled(
			started.map(async (client) => (await client).stop()),
		);
	}
}

const fail = (message: string): Use<never> => ({
	ok: false,
	message,
	quiet: false,
});
