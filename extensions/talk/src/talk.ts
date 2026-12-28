import type {
	ExtensionContext,
	ExtensionPrivateFile,
	ExtensionSecrets,
} from 'svarness';
import { mic_level } from './level.ts';
import {
	destination,
	is_local,
	sample_rate,
	type Attachments,
	type SpeechHandlers,
	type SpeechSession,
	type TalkProvider,
} from './provider.ts';
import { talk_providers } from './providers/index.ts';
import { pw_record, type Recorder } from './recorder.ts';
import {
	parse_talk_file,
	stored_choice,
	type TalkFile,
} from './store.ts';

export type TalkContext = Pick<
	ExtensionContext,
	'attachments' | 'composer' | 'set_status' | 'signal'
> & {
	ui: Pick<ExtensionContext['ui'], 'notify' | 'panel'>;
	session?: Pick<NonNullable<ExtensionContext['session']>, 'model'>;
};

export type TalkStatus = ReturnType<Talk['status']>;

type SetupChoice = {
	provider: string;
	endpoint?: string;
	model?: string;
	key?: string;
};

export type Recording = {
	stop(): Promise<void>;
	cancel(): void;
};

const keep = (value: string | undefined, before?: string) =>
	value === undefined ? before : value || undefined;

export class Talk {
	readonly #file: ExtensionPrivateFile;
	readonly #secrets: ExtensionSecrets;
	// Keys by provider id, loaded once so status stays synchronous.
	readonly #keys = new Map<string, string>();
	#cached?: TalkFile;
	#error?: string;
	readonly #env: Record<string, string | undefined>;
	readonly #providers: readonly TalkProvider[];
	readonly #listeners = new Set<() => void>();
	readonly #recorder: Recorder;

	constructor({
		file,
		secrets,
		env = process.env,
		providers = talk_providers,
		recorder = pw_record,
	}: {
		file: ExtensionPrivateFile;
		secrets: ExtensionSecrets;
		env?: Record<string, string | undefined>;
		providers?: readonly TalkProvider[];
		recorder?: Recorder;
	}) {
		this.#file = file;
		this.#secrets = secrets;
		this.#env = env;
		this.#providers = providers;
		this.#recorder = recorder;
	}

	// Secret names are provider ids.
	async load() {
		for (const id of this.#key_ids())
			this.#cache_key(id, await this.#secrets.get(id));
	}

	#cache_key(id: string, key: string | undefined) {
		if (key) this.#keys.set(id, key);
		else this.#keys.delete(id);
	}

	#write_key(id: string, key: string | undefined) {
		return key
			? this.#secrets.set(id, key)
			: this.#secrets.delete(id);
	}

	get path() {
		return this.#file.path;
	}

	get error() {
		this.#read();

		return this.#error;
	}

	subscribe(update: () => void) {
		this.#listeners.add(update);

		return () => this.#listeners.delete(update);
	}

	providers() {
		const file = this.#read();

		return this.#providers.map((p) => this.#resolve(file, p));
	}

	status() {
		const file = this.#read();

		return this.#resolve(file);
	}

	async setup(choice: SetupChoice) {
		const provider = this.#find(choice.provider);

		const apply = (file: TalkFile) => {
			if (provider.mode === 'dictation') {
				const before = stored_choice(file, provider.id);

				if (!before && Object.hasOwn(file.providers, provider.id))
					throw new Error('Invalid provider in talk.json.');

				file.providers[provider.id] = {
					...before,
					endpoint: keep(choice.endpoint, before?.endpoint),
					model: keep(choice.model, before?.model),
				};
			}

			file.provider = provider.id;
			file.enabled = true;
		};

		if (provider.mode === 'dictation' && choice.key !== undefined) {
			const { id } = provider;
			const previous = await this.#secrets.get(id);
			await this.#write_key(id, choice.key);

			try {
				this.#update(apply);
			} catch (error) {
				await this.#write_key(id, previous);
				throw error;
			}

			this.#cache_key(id, choice.key);
		} else this.#update(apply);

		this.#notify();

		return this.status();
	}

	enable(on: boolean) {
		this.#update((file) => {
			file.enabled = on;
		});
		this.#notify();

		return this.status();
	}

	async forget() {
		this.#update((file) => {
			file.enabled = false;
		});

		const had = this.#keys.size > 0;

		for (const id of this.#key_ids()) {
			await this.#secrets.delete(id);
			this.#keys.delete(id);
		}

		this.#notify();

		return had;
	}

	listen(on: SpeechHandlers, target?: Attachments): SpeechSession {
		const file = this.#read();

		if (!file.enabled)
			throw new Error('Talk is off. /talk setup or /talk on.');

		const r = this.#resolve(file);

		if (r.mode === 'native') {
			if (!r.provider.supports(target))
				throw new Error(r.unavailable);

			return r.provider.open(target);
		}

		if (!r.ready)
			throw new Error(
				`Talk needs a ${r.provider.name} key. /talk setup stores one.`,
			);

		const key =
			this.#keys.get(r.provider.id) ||
			(r.key_source ? this.#env[r.key_source] : undefined);

		return r.provider.open(
			{ endpoint: r.endpoint, model: r.model, key },
			on,
		);
	}

	record(
		on: SpeechHandlers & {
			level?(level: number, seconds: number): void;
		},
		target?: Attachments,
	): Recording {
		const session = this.listen(on, target);
		let bytes = 0;

		const recording = this.#recorder({
			data(pcm) {
				bytes += pcm.byteLength;
				on.level?.(
					mic_level(pcm),
					Math.floor(bytes / (2 * sample_rate)),
				);
				session.send(pcm);
			},
			error(message) {
				session.cancel();
				on.error(message);
			},
		});

		return {
			stop() {
				recording.stop();

				return session.finish();
			},
			cancel() {
				recording.stop();
				session.cancel();
			},
		};
	}

	#read(): TalkFile {
		try {
			this.#cached ??= parse_talk_file(this.#file.read());
			this.#error = undefined;

			return this.#cached;
		} catch (e) {
			this.#error =
				e instanceof Error ? e.message : `Cannot read ${this.path}.`;

			return { enabled: false, providers: {} };
		}
	}

	#update(change: (file: TalkFile) => void) {
		this.#cached = undefined;

		const edit = (text: string) => {
			const file = parse_talk_file(text);
			change(file);

			return JSON.stringify(file, null, '\t') + '\n';
		};

		this.#file.update(edit);
	}

	#notify() {
		for (const update of this.#listeners) update();
	}

	#key_ids() {
		return this.#providers
			.filter((p) => p.mode === 'dictation')
			.map((p) => p.id);
	}

	#find(id: string | undefined) {
		return (
			this.#providers.find((p) => p.id === id) ?? this.#providers[0]
		);
	}

	#resolve(file: TalkFile, candidate?: TalkProvider) {
		const selected = this.#find(file.provider);
		const provider = candidate ?? selected;
		const enabled = file.enabled && selected === provider;

		if (provider.mode === 'native')
			return {
				mode: provider.mode,
				provider,
				enabled,
				ready: enabled,
				unavailable: `${provider.name} needs an idle main chat with a supported model, such as ${provider.example}.`,
			} as const;

		const chosen = stored_choice(file, provider.id);
		const endpoint = chosen?.endpoint ?? provider.defaults.endpoint;
		const model = chosen?.model ?? provider.defaults.model;

		const env_key = provider
			.env_keys(endpoint)
			.find((name) => this.#env[name]);

		const key_source = this.#keys.has(provider.id)
			? 'stored'
			: env_key;

		const needs_key = provider.key === 'required' && !key_source;

		return {
			mode: provider.mode,
			provider,
			enabled,
			needs_key,
			ready: enabled && !needs_key,
			endpoint,
			model,
			destination: destination(endpoint),
			local: is_local(endpoint),
			key_source,
		} as const;
	}
}
