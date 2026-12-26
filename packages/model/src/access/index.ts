import {
	builtin_models,
	clamp_thinking_level,
	cleanup_session_resources,
	get_supported_thinking_levels,
	InMemoryCredentialStore,
	type Api,
	type AuthInteraction,
	type AuthType,
	type Context,
	type CredentialStore,
	type Model,
	type Models,
	type ModelThinkingLevel,
	type Provider,
	type SimpleStreamOptions,
} from '@svarness/ai';
import { randomUUID } from 'node:crypto';
import { ConfigurationError } from '../protocol.ts';
import {
	AuthFileError,
	default_auth_path,
	update_private_file,
} from './auth-file.ts';
import { classifier_access } from './classifier.ts';
import { file_credentials } from './credentials.ts';

export type LoginMethod = { type: AuthType; label: string };

export type ProviderInfo = {
	id: string;
	name: string;
	methods: readonly LoginMethod[];
};

export type ModelInfo = {
	provider: string;
	id: string;
	name: string;
	context_window?: number;
	thinking: readonly ModelThinkingLevel[];
};

export type Selection = {
	provider?: string;
	model?: string;
	thinking?: string;
};

export type CredentialSource = {
	provider: string;
	source: string;
	type: AuthType;
};

export function login_methods(provider: Provider): LoginMethod[] {
	const { apiKey: api_key, oauth } = provider.auth;
	const methods: LoginMethod[] = [];

	if (oauth)
		methods.push({
			type: 'oauth',
			label: oauth.loginLabel ?? `Sign in to ${oauth.name}`,
		});

	if (api_key?.login)
		methods.push({ type: 'api_key', label: api_key.name });

	return methods;
}

function model_info(model: Model<Api>): ModelInfo {
	return {
		provider: model.provider,
		id: model.id,
		name: model.name,
		context_window: model.contextWindow,
		thinking: model.reasoning
			? get_supported_thinking_levels(model)
			: [],
	};
}

const session_owners = new Map<string, number>();

function cleanup_if_unused(id: string) {
	if (session_owners.has(id)) return;

	try {
		cleanup_session_resources(id);
	} catch {}
}

function model_requests(
	runtime: Models,
	settle: () => Promise<void>,
) {
	const sessions = new Set<string>();
	const stop = new AbortController();
	let closing: Promise<void> | undefined;

	function close() {
		stop.abort();

		for (const id of sessions) {
			const remaining = session_owners.get(id)! - 1;

			if (remaining) session_owners.set(id, remaining);
			else {
				session_owners.delete(id);
				cleanup_if_unused(id);
			}
		}

		return settle();
	}

	return {
		...classifier_access(runtime, stop.signal),
		stream(
			model: Model<Api>,
			context: Context,
			options: SimpleStreamOptions,
		) {
			stop.signal.throwIfAborted();
			const { sessionId: id, signal } = options;

			if (!id || options.cacheRetention === 'none')
				return runtime.stream_simple(model, context, options);

			const events = runtime.stream_simple(model, context, {
				...options,
				signal: signal
					? AbortSignal.any([signal, stop.signal])
					: stop.signal,
			});

			if (!sessions.has(id)) {
				sessions.add(id);
				session_owners.set(id, (session_owners.get(id) ?? 0) + 1);
			}

			const settled = () => {
				if (stop.signal.aborted) cleanup_if_unused(id);
			};

			void events.result().then(settled, settled);

			return events;
		},
		close: () => (closing ??= close()),
	};
}

type Catalog = 'chat' | 'classifier' | 'all';

function installation_id(path: string) {
	let id = '';
	update_private_file(path + '.device', (text) => {
		id = text.trim() === '{}' ? randomUUID() : text.trim();

		return id;
	});

	return id;
}

function provider_access(
	runtime: Models,
	auth_path: string,
	credentials: CredentialStore,
	auth_error: string | undefined,
) {
	const available = (catalog: Catalog) =>
		runtime.get_providers().filter((p) => {
			if (!p.auth.apiKey && !p.auth.oauth) return false;

			if (catalog !== 'classifier' && p.getModels().length)
				return true;

			return (
				catalog !== 'chat' &&
				runtime.get_models_of_type('classifier', p.id).length > 0
			);
		});

	const writable = () => {
		if (auth_error) throw new ConfigurationError(auth_error);
	};

	async function source(
		id: string,
		accounts = credentials.list(),
	): Promise<CredentialSource | undefined> {
		const provider = runtime.get_provider(id);
		const stored = (await accounts).find((c) => c.providerId === id);

		if (!provider) return undefined;

		if (stored)
			return { provider: id, source: 'stored', type: stored.type };

		const check = await runtime.check_auth(id).catch(() => undefined);

		return check
			? {
					provider: id,
					source: check.source ?? 'environment',
					type: check.type,
				}
			: undefined;
	}

	return {
		providers(catalog: Catalog = 'chat'): ProviderInfo[] {
			return available(catalog).map((p) => ({
				id: p.id,
				name: p.name,
				methods: login_methods(p),
			}));
		},
		provider_name(id: string) {
			return runtime.get_provider(id)?.name ?? id;
		},
		source: (id: string) => source(id),
		async configured(
			catalog: Catalog = 'chat',
		): Promise<CredentialSource[]> {
			const out: CredentialSource[] = [];
			const accounts = credentials.list();

			for (const p of available(catalog)) {
				const found = await source(p.id, accounts);

				if (found) out.push(found);
			}

			return out;
		},
		async stored() {
			return (await credentials.list()).map((c) => c.providerId);
		},
		async login(
			provider: string,
			type: AuthType,
			interaction: AuthInteraction,
		) {
			writable();
			const p = runtime.get_provider(provider);

			if (!p || !login_methods(p).some((m) => m.type === type))
				throw new ConfigurationError(
					`${provider} does not offer that sign-in here.`,
				);
			await runtime.login(provider, type, interaction, {
				agentName: 'svarness',
				get_device_id: () => installation_id(auth_path),
			});
		},
		async logout(provider: string) {
			writable();
			await runtime.logout(provider);
		},
	};
}

export type ModelAccess = Awaited<
	ReturnType<typeof open_model_access>
>;

export async function open_model_access({
	auth_path = default_auth_path(),
}: {
	auth_path?: string;
} = {}) {
	let auth_error: string | undefined;
	let file: ReturnType<typeof file_credentials> | undefined;

	try {
		file = file_credentials(auth_path);
	} catch (error) {
		auth_error =
			error instanceof AuthFileError
				? error.message
				: `Cannot prepare ${auth_path}.`;
	}

	const credentials = file?.store ?? new InMemoryCredentialStore();
	const runtime = builtin_models({ credentials });

	const providers = provider_access(
		runtime,
		auth_path,
		credentials,
		auth_error,
	);

	return {
		auth_path,
		auth_error,
		...providers,
		models(provider: string): ModelInfo[] {
			return runtime.get_models(provider).map(model_info);
		},
		model(provider: string, id: string): ModelInfo | undefined {
			const model = runtime.get_model(provider, id);

			return model && model_info(model);
		},
		async check_selection({ provider, model: id }: Selection) {
			const credentials = provider
				? await providers.source(provider)
				: (await providers.configured())[0];

			if (!credentials)
				return {
					missing: 'credentials' as const,
					message: provider
						? `No credentials for ${providers.provider_name(provider)}. Use /login or set its API key environment variable.`
						: 'No model provider is set up. Use /login, or set a provider API key such as OPENAI_API_KEY.',
				};

			const model = id && runtime.get_model(credentials.provider, id);

			if (model) return { model };
			const name = providers.provider_name(credentials.provider);

			return {
				missing: 'model' as const,
				message: id
					? `${name} has no model ${id}. Choose one with /model.`
					: `Choose a model for ${name} with /model.`,
			};
		},
		async resolve(selection: Selection) {
			const result = await this.check_selection(selection);

			if (result.missing)
				throw new ConfigurationError(result.message);
			const { model } = result;

			const level = clamp_thinking_level(
				model,
				(selection.thinking || 'off') as ModelThinkingLevel,
			);

			return {
				model,
				reasoning:
					model.reasoning && level !== 'off' ? level : undefined,
			};
		},
		...model_requests(runtime, async () => file?.settle()),
		register(provider: Provider) {
			runtime.set_provider(provider);
		},
	};
}
