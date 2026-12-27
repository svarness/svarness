import { adapter_for } from './adapters.ts';
import type { AuthLoginOptions, AuthOptions } from './auth.ts';
import {
	create_auth,
	InMemoryCredentialStore,
	race_with_abort_signal,
} from './auth.ts';
import type { CatalogEntry } from './catalog.ts';
import { catalog } from './catalog.ts';
import { with_reply_cap } from './estimate.ts';
import { failure_reply, lazy_stream, make_stream } from './stream.ts';
import type {
	AssistantStream,
	AuthInteraction,
	AuthType,
	ClassifierContext,
	ClassifierModel,
	ClassifierResult,
	Context,
	CredentialStore,
	Model,
	ModelAuth,
	Provider,
	SimpleStreamOptions,
} from './types.ts';

export type ModelType = 'chat' | 'classifier' | 'all';

/**
 * Sign-in options passed to a provider's login flow. `agentName` is the name
 * this app introduces itself with; `get_device_id` lets a host pin the device
 * identifier a provider's OAuth flow reports.
 */
export type RuntimeLoginOptions = AuthLoginOptions & {
	get_device_id?: () => string;
};

export type ModelsOptions = {
	/** Credential storage; defaults to an empty in-memory store. */
	credentials?: CredentialStore;
	/** Ambient environment reader, for offline tests; defaults to `process.env`. */
	env?: (name: string) => string | undefined;
	/** Injected OAuth flows, for offline tests; defaults to `oauth.ts`. */
	flows?: AuthOptions['flows'];
};

/** Options as they may come back from authorization, before they are trimmed. */
type AuthorizedOptions = SimpleStreamOptions & {
	baseUrl?: string;
	auth?: ModelAuth;
};

function merge_headers(
	base: Record<string, string | null> | undefined,
	extra: Record<string, string | null> | undefined,
): Record<string, string | null> | undefined {
	if (!base) return extra;

	if (!extra) return base;

	return { ...base, ...extra };
}

function is_chat(model: Model | ClassifierModel): model is Model {
	return model.type === undefined || model.type === 'chat';
}

function message_of(cause: unknown): string {
	if (cause instanceof Error) return cause.message || cause.name;

	return String(cause);
}

/**
 * The model collection. Read accessors return chat models; the `*OfType`
 * accessors return one model type, with classifier models coming from the
 * catalog because a provider does not list them.
 */
export class Models {
	#providers = new Map<string, Provider>();
	#entries: CatalogEntry[] = [];
	#classifiers = new Map<string, ClassifierModel[]>();
	#credentials: CredentialStore;
	#auth_options: AuthOptions;
	#auth_object?: ReturnType<typeof create_auth>;

	constructor(options: ModelsOptions = {}) {
		this.#credentials =
			options.credentials ?? new InMemoryCredentialStore();

		const auth_options: AuthOptions = {};

		if (options.env) auth_options.env = options.env;

		if (options.flows) auth_options.flows = options.flows;

		this.#auth_options = auth_options;
		this.#entries = catalog();

		// The catalog is read once: it is a static inventory, and every lookup
		// after this point is against the current provider set.
		for (const entry of this.#entries) {
			const id = entry.provider.id;

			this.#providers.set(id, entry.provider);

			if (entry.classifiers.length)
				this.#classifiers.set(id, entry.classifiers);
		}
	}

	#auth() {
		// The index holds the current provider object per catalog id, so a
		// registered provider keeps its catalog environment keys and supplies its
		// own auth hooks. Providers added after construction resolve through
		// `provider_for`.
		this.#auth_object ??= create_auth(
			this.#credentials,
			this.#catalog_entries(),
			{
				...this.#auth_options,
				provider_for: (id) => this.#providers.get(id),
			},
		);

		return this.#auth_object;
	}

	/** The catalog entries, with each provider as it is now registered. */
	#catalog_entries(): CatalogEntry[] {
		return this.#entries.map((entry) => ({
			...entry,
			provider:
				this.#providers.get(entry.provider.id) ?? entry.provider,
		}));
	}

	/** Every model known for one provider or for all of them, of any type. */
	#models(id: string): readonly (Model | ClassifierModel)[] {
		const provider = this.#providers.get(id);
		const classifiers = this.#classifiers.get(id) ?? [];

		if (!provider) return classifiers;

		let models: readonly Model[];

		try {
			models = provider.getModels();
		} catch {
			return classifiers;
		}

		return [...classifiers, ...models];
	}

	get_providers(): readonly Provider[] {
		return Array.from(this.#providers.values());
	}

	get_provider(id: string): Provider | undefined {
		return this.#providers.get(id);
	}

	/** Chat models of one provider, or of every provider in order. */
	get_models(provider?: string): readonly Model[] {
		if (provider !== undefined)
			return this.#models(provider).filter(is_chat);

		const models: Model[] = [];

		for (const id of this.#providers.keys())
			models.push(...this.#models(id).filter(is_chat));

		return models;
	}

	get_model(provider: string, id: string): Model | undefined {
		return this.get_models(provider).find((model) => model.id === id);
	}

	get_models_of_type(
		type: 'chat',
		provider?: string,
	): readonly Model[];
	get_models_of_type(
		type: 'classifier',
		provider?: string,
	): readonly ClassifierModel[];
	get_models_of_type(
		type: 'all',
		provider?: string,
	): readonly (Model | ClassifierModel)[];
	get_models_of_type(
		type: ModelType,
		provider?: string,
	): readonly (Model | ClassifierModel)[] {
		const ids =
			provider === undefined
				? [...this.#providers.keys()]
				: [provider];

		const models: (Model | ClassifierModel)[] = [];

		for (const id of ids) {
			if (type === 'all') models.push(...this.#models(id));
			else if (type === 'chat')
				models.push(...this.#models(id).filter(is_chat));
			else
				models.push(
					...this.#models(id).filter(
						(model) => model.type === 'classifier',
					),
				);
		}

		return models;
	}

	get_model_of_type(
		type: 'chat',
		provider: string,
		id: string,
	): Model | undefined;
	get_model_of_type(
		type: 'classifier',
		provider: string,
		id: string,
	): ClassifierModel | undefined;
	get_model_of_type(
		type: 'all',
		provider: string,
		id: string,
	): Model | ClassifierModel | undefined;
	get_model_of_type(
		type: ModelType,
		provider: string,
		id: string,
	): Model | ClassifierModel | undefined {
		const models =
			type === 'all'
				? this.#models(provider)
				: type === 'chat'
					? this.#models(provider).filter(is_chat)
					: this.#models(provider).filter(
							(model) => model.type === 'classifier',
						);

		return models.find((model) => model.id === id);
	}

	/** How `provider` would authorize right now, without making a request. */
	async check_auth(
		id: string,
	): Promise<{ source?: string; type: AuthType } | undefined> {
		return this.#auth().check_auth(id);
	}

	async login(
		id: string,
		type: AuthType,
		interaction: AuthInteraction,
		options: RuntimeLoginOptions = {},
	): Promise<void> {
		await this.#auth().login(id, type, interaction, options);
	}

	async logout(id: string): Promise<void> {
		await this.#auth().logout(id);
	}

	/** Add or replace a provider, such as one an extension or test registers. */
	set_provider(provider: Provider): void {
		this.#providers.set(provider.id, provider);
		this.#auth_object = undefined;
	}

	/**
	 * Resolve auth for one request and apply what it supplies: an API key,
	 * headers (a subscription token may be headers only) and a base URL override
	 * (Copilot). Explicit request options win per field.
	 */
	async #prepare<TModel extends Model | ClassifierModel>(
		model: TModel,
		options: SimpleStreamOptions,
	): Promise<{ model: TModel; options: SimpleStreamOptions }> {
		// Stop waiting for the stream on abort, but leave the store responsible
		// for finishing any rotation under its cross-session lock.
		options.signal?.throwIfAborted();
		const pending = this.#auth().authorize(model.provider, options);

		const authorized: AuthorizedOptions = await (options.signal
			? race_with_abort_signal(pending, options.signal)
			: pending);

		const { baseUrl, auth, ...rest } = authorized;

		const api_key =
			options.apiKey ?? auth?.apiKey ?? authorized.apiKey;

		const headers = merge_headers(
			auth?.headers,
			authorized.headers ?? options.headers,
		);

		let base_url = baseUrl ?? auth?.baseUrl;
		const request_options: SimpleStreamOptions = { ...rest };

		if (api_key !== undefined) request_options.apiKey = api_key;

		if (headers !== undefined) request_options.headers = headers;

		if (model.provider === 'azure') {
			const env = { ...request_options.env };

			for (const key of [
				'AZURE_OPENAI_BASE_URL',
				'AZURE_OPENAI_RESOURCE_NAME',
				'AZURE_OPENAI_DEPLOYMENT_NAME_MAP',
				'AZURE_OPENAI_API_VERSION',
			]) {
				const value = process.env[key];

				if (value) env[key] ??= value;
			}

			request_options.env = env;
		}

		if (
			model.provider === 'cloudflare-workers-ai' ||
			model.provider === 'cloudflare-ai-gateway'
		) {
			base_url = (base_url ?? model.baseUrl).replace(
				/\{(CLOUDFLARE_ACCOUNT_ID|CLOUDFLARE_GATEWAY_ID)\}/g,
				(_, key: string) => {
					const value =
						request_options.env?.[key] ?? process.env[key];

					if (!value) throw new Error('Missing ' + key);

					return encodeURIComponent(value);
				},
			);

			if (model.provider === 'cloudflare-ai-gateway' && api_key) {
				request_options.headers = {
					'cf-aig-authorization': 'Bearer ' + api_key,
					...headers,
				};
				delete request_options.apiKey;
			}
		}

		return {
			model:
				base_url === undefined
					? model
					: { ...model, baseUrl: base_url },
			options: request_options,
		};
	}

	/**
	 * Stream one request for `model`. Authorization and setup failures are
	 * reported as an error reply, never thrown, so `result()` always resolves.
	 * A model whose api has no adapter fails by name rather than routing to
	 * another provider.
	 */
	stream_simple(
		model: Model,
		context: Context,
		options: SimpleStreamOptions = {},
	): AssistantStream {
		const provider = this.#providers.get(model.provider);

		if (!provider)
			return make_stream(
				model,
				async () =>
					failure_reply(model, `Unknown provider: ${model.provider}`),
				{ signal: options.signal },
			);

		return lazy_stream(
			model,
			async () => {
				const { model: request_model, options: request_options } =
					await this.#prepare(model, options);

				if (provider.streamSimple)
					return provider.streamSimple(
						request_model,
						context,
						request_options,
					);

				const adapter = await adapter_for(request_model.api)?.load();

				if (!adapter)
					return make_stream(
						request_model,
						async () =>
							failure_reply(
								request_model,
								`Provider ${request_model.provider} has no stream implementation for api "${request_model.api}".`,
							),
						{ signal: request_options.signal },
					);

				const capped = with_reply_cap(
					request_model,
					context,
					request_options,
				);

				return make_stream(
					request_model,
					(emit) => adapter(request_model, context, capped, emit),
					{ signal: request_options.signal },
				);
			},
			{ signal: options.signal },
		);
	}

	/**
	 * Classify with a classifier model. A provider's own `classify` wins;
	 * otherwise the shared classifier adapter handles it, and a base URL or
	 * headers from authorization are applied first. Failures are returned as a
	 * result with `stopReason` and no answers.
	 */
	async classify(
		model: ClassifierModel,
		context: ClassifierContext,
		options: SimpleStreamOptions = {},
	): Promise<ClassifierResult> {
		try {
			const provider = this.#providers.get(model.provider);

			if (!provider)
				throw new Error(`Unknown provider: ${model.provider}`);

			const { model: request_model, options: request_options } =
				await this.#prepare(model, options);

			if (provider.classify)
				return await provider.classify(
					request_model,
					context,
					request_options,
				);

			const { classify } = await import('./classifier.ts');

			return await classify(request_model, context, request_options);
		} catch (error) {
			const aborted = options.signal?.aborted === true;

			return {
				api: model.api,
				provider: model.provider,
				model: model.id,
				answers: {},
				stopReason: aborted ? 'aborted' : 'error',
				errorMessage: message_of(error),
				timestamp: Date.now(),
			};
		}
	}
}

/** Every catalogued provider, with `credentials` as the credential store. */
export function builtin_models(options: ModelsOptions = {}): Models {
	return new Models(options);
}
