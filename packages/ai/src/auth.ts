import type { CatalogEntry } from './catalog.ts';
import {
	cloud_auth_hooks,
	cloud_authorization_header,
	default_access_token,
	default_file_exists,
	default_homedir,
	type CloudAuthContext,
	type CloudAuthHooks,
	type CloudAuthOverrides,
	type CloudAuthPlan,
} from './cloud-auth.ts';
import { MissingProviderSdk } from './optional.ts';
import type {
	ApiKeyCredential,
	AuthCheck,
	AuthInteraction,
	AuthOperationOptions,
	AuthType,
	Credential,
	CredentialStore,
	ModelAuth,
	OAuthCredential,
	Provider,
	ProviderHeaders,
	SimpleStreamOptions,
} from './types.ts';

/**
 * Auth for the model collection: credential storage, api-key and OAuth
 * sign-in, and request authorization.
 *
 * Resolution follows the behaviour the host already relies on:
 * - a stored credential owns the provider; environment keys are read only when
 *   nothing is stored, or when a stored api_key has no key;
 * - a stored credential without a matching method is an error, never a silent
 *   environment fallback;
 * - an OAuth token within the shared refresh window of expiry
 *   (`oauth/expiry.ts`) is refreshed once under the credential store's lock and
 *   persisted before the lock is released;
 * - a provider's own `auth.oauth` hooks win over the built-in flow for its id,
 *   so a registered provider keeps its own login, refresh and toAuth;
 * - providers with no auth method (keyless local servers) and providers whose
 *   credentials are ambient (AWS profile, Application Default Credentials)
 *   pass the request through, because the adapter resolves those itself;
 * - the cloud providers with per-provider credentials (Cloudflare, Amazon
 *   Bedrock, Google Vertex AI) resolve through `cloud-auth.ts`, which reports
 *   what is configured, prompts for what is not, and mints a Vertex ADC token
 *   only when a request is authorized.
 */

const OAUTH_REFRESH_TIMEOUT_MS = 15_000;

type AuthFailureCode = 'provider' | 'auth' | 'oauth';

/** Error carrying the failure category the collection maps onto its own codes. */
export type AuthFailure = Error & { code: AuthFailureCode };

export function auth_failure(
	code: AuthFailureCode,
	message: string,
	cause?: unknown,
): AuthFailure {
	return Object.assign(new Error(message, { cause }), { code });
}

/** Options after authorization, plus a flow-supplied endpoint override. */
export type AuthorizedRequest = SimpleStreamOptions & {
	baseUrl?: string;
};

/**
 * Login options forwarded verbatim to the flow. `agentName` is the shared one;
 * device ids, gateways and callback ports belong to individual flows.
 */
export type { OAuthLoginOptions as AuthLoginOptions } from './oauth/flow.ts';

import { credential_needs_refresh } from './oauth/expiry.ts';
import type { OAuthLoginOptions as AuthLoginOptions } from './oauth/flow.ts';

function operation_signal(
	signal: AbortSignal | undefined,
): AbortSignal {
	return signal ?? new AbortController().signal;
}

export function race_with_abort_signal<T>(
	work: Promise<T>,
	signal: AbortSignal,
): Promise<T> {
	if (signal.aborted) return Promise.reject(signal.reason);

	return new Promise<T>((resolve, reject) => {
		const on_abort = () => reject(signal.reason);

		signal.addEventListener('abort', on_abort, { once: true });
		work.then(
			(value) => {
				signal.removeEventListener('abort', on_abort);
				resolve(value);
			},
			(error) => {
				signal.removeEventListener('abort', on_abort);
				reject(error);
			},
		);
	});
}

function read_ambient_env(name: string): string | undefined {
	return process.env[name];
}

function env_api_key(
	env_keys: readonly string[],
	overlay: Record<string, string> | undefined,
	read_env: (name: string) => string | undefined,
): { key: string; source: string } | undefined {
	for (const name of env_keys) {
		const value = overlay?.[name] || read_env(name);

		if (value) return { key: value, source: name };
	}

	return undefined;
}

/** Derived auth headers first; a request header can override or null them. */
function merge_headers(
	derived: ProviderHeaders | undefined,
	request: ProviderHeaders | undefined,
): ProviderHeaders | undefined {
	if (!derived && !request) return undefined;

	return { ...derived, ...request };
}

/** Request env wins over credential env; an empty merge adds no field. */
function merge_env(
	stored: Record<string, string> | undefined,
	request: Record<string, string> | undefined,
): Record<string, string> | undefined {
	if (!stored && !request) return undefined;

	const merged = { ...stored, ...request };

	return Object.keys(merged).length ? merged : undefined;
}

function apply_model_auth(
	request: SimpleStreamOptions,
	derived: ModelAuth,
): AuthorizedRequest {
	const headers = merge_headers(derived.headers, request.headers);
	const authorized: AuthorizedRequest = { ...request };

	if (derived.apiKey) authorized.apiKey = derived.apiKey;

	if (headers) authorized.headers = headers;

	if (derived.baseUrl) authorized.baseUrl = derived.baseUrl;

	return authorized;
}

/**
 * Default in-memory credential store. Keyed by `Provider.id`, one credential
 * per provider. Writes serialize per provider through a promise chain; a
 * caller aborted while queued rejects at once, while work already started runs
 * to completion so a rotated OAuth token is never discarded.
 */
export class InMemoryCredentialStore implements CredentialStore {
	#credentials = new Map<string, Credential>();
	#chains = new Map<string, Promise<void>>();

	#enqueue<T>(
		provider_id: string,
		task: () => Promise<T>,
		signal: AbortSignal | undefined,
	): Promise<T> {
		const stop = operation_signal(signal);

		const previous =
			this.#chains.get(provider_id) ?? Promise.resolve();

		const queued = (async () => {
			await previous.catch(() => {});

			stop.throwIfAborted();

			return task();
		})();

		const tail = queued.then(
			() => {},
			() => {},
		);

		this.#chains.set(provider_id, tail);
		void tail.then(() => {
			if (this.#chains.get(provider_id) === tail)
				this.#chains.delete(provider_id);
		});

		return race_with_abort_signal(queued, stop);
	}

	async read(
		provider_id: string,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		options?.signal?.throwIfAborted();

		return this.#credentials.get(provider_id);
	}

	async list(
		options?: AuthOperationOptions,
	): Promise<{ providerId: string; type: AuthType }[]> {
		options?.signal?.throwIfAborted();

		return Array.from(
			this.#credentials,
			([providerId, { type }]) => ({ providerId, type }),
		);
	}

	modify(
		provider_id: string,
		change: (
			current: Credential | undefined,
		) => Promise<Credential | undefined>,
		options?: AuthOperationOptions,
	): Promise<Credential | undefined> {
		return this.#enqueue(
			provider_id,
			async () => {
				const current = this.#credentials.get(provider_id);
				const next = await change(current);

				options?.signal?.throwIfAborted();

				if (next !== undefined)
					this.#credentials.set(provider_id, next);

				return next ?? current;
			},
			options?.signal,
		);
	}

	delete(
		provider_id: string,
		options?: AuthOperationOptions,
	): Promise<void> {
		return this.#enqueue(
			provider_id,
			async () => {
				this.#credentials.delete(provider_id);
			},
			options?.signal,
		);
	}
}

/**
 * OAuth flows for a provider id. Built-in flows come from `oauth.ts`; a
 * provider may instead carry the same flows in its own `auth.oauth`.
 */
export type AuthFlows = {
	login(
		id: string,
		interaction: AuthInteraction,
		options?: AuthLoginOptions,
	): Promise<OAuthCredential>;
	refresh(
		id: string,
		credential: OAuthCredential,
		signal: AbortSignal,
	): Promise<OAuthCredential>;
	/** Headers-only auth is valid: some flows derive no api key at all. */
	authorize(
		id: string,
		credential: OAuthCredential,
	): Promise<ModelAuth>;
};

/** Load sign-in code only for a provider that needs OAuth. */
export async function default_auth_flows(
	clients?: ReadonlyMap<string, string>,
): Promise<AuthFlows> {
	const { oauth_login, oauth_refresh, oauth_authorize } =
		await import('./oauth.ts');

	return {
		login: (id, interaction, options) =>
			oauth_login(id, interaction, {
				...options,
				client_id: options?.client_id ?? clients?.get(id),
			}),
		refresh(id, credential, signal) {
			// Credentials saved before the app recorded client IDs use its registration.
			const client_id = credential.client_id ?? clients?.get(id);

			return oauth_refresh(id, { ...credential, client_id }, signal);
		},
		authorize: async (id, credential) =>
			oauth_authorize(id, credential),
	};
}

/**
 * Refresh a stored OAuth credential under the credential store's lock and
 * persist it before the lock is released. `needs_refresh` is re-checked under
 * the lock, so concurrent callers and processes refresh once.
 *
 * `signal` cancels only the wait for the lock. Once a refresh starts the
 * provider may already have rotated the refresh token, so the refresh and its
 * persistence ignore `signal` and are bounded only by a timeout; a cancelled
 * caller could otherwise discard the only valid refresh token.
 *
 * Resolves with the stored OAuth credential after the operation, or undefined
 * when the provider no longer has an OAuth credential.
 */
export async function refresh_stored_oauth(
	store: CredentialStore,
	provider_id: string,
	refresh: AuthFlows['refresh'],
	needs_refresh: (credential: OAuthCredential) => boolean,
	signal: AbortSignal,
): Promise<OAuthCredential | undefined> {
	let stored: Credential | undefined;
	const lock_wait = new AbortController();
	const cancel_lock_wait = () => lock_wait.abort(signal.reason);

	signal.addEventListener('abort', cancel_lock_wait, { once: true });

	if (signal.aborted) cancel_lock_wait();

	try {
		stored = await store.modify(
			provider_id,
			async (current) => {
				signal.removeEventListener('abort', cancel_lock_wait);
				signal.throwIfAborted();

				if (current?.type !== 'oauth') return undefined;

				if (!needs_refresh(current)) return undefined;

				let refreshed: OAuthCredential;

				try {
					refreshed = await refresh(
						provider_id,
						current,
						AbortSignal.timeout(OAUTH_REFRESH_TIMEOUT_MS),
					);
				} catch (error) {
					throw auth_failure(
						'oauth',
						`OAuth refresh failed for ${provider_id}.`,
						error,
					);
				}

				return { ...refreshed, type: 'oauth' };
			},
			{ signal: lock_wait.signal },
		);
	} catch (error) {
		if (
			error instanceof Error &&
			'code' in error &&
			error.code === 'oauth'
		)
			throw error;

		signal.throwIfAborted();
		throw auth_failure(
			'auth',
			`Credential store modify failed for ${provider_id}.`,
			error,
		);
	} finally {
		signal.removeEventListener('abort', cancel_lock_wait);
	}

	return stored?.type === 'oauth' ? stored : undefined;
}

type IndexedProvider = { provider: Provider; env_keys: string[] };

function index_entries(
	entries: readonly CatalogEntry[],
): Map<string, IndexedProvider> {
	const index = new Map<string, IndexedProvider>();

	for (const { provider, env_keys } of entries) {
		const found = index.get(provider.id);

		if (!found) {
			index.set(provider.id, {
				provider,
				env_keys: [...env_keys],
			});

			continue;
		}

		for (const key of env_keys)
			if (!found.env_keys.includes(key)) found.env_keys.push(key);
	}

	return index;
}

export type AuthOptions = {
	/** Application registrations by provider ID for the built-in flows. */
	oauth_clients?: ReadonlyMap<string, string>;
	/** Override the built-in OAuth flows. */
	flows?: AuthFlows;
	/** Ambient environment reader. Defaults to `process.env`. */
	env?: (name: string) => string | undefined;
	/**
	 * Providers registered after construction (host or extension custom
	 * providers). They resolve their own OAuth hooks and have no environment
	 * keys of their own.
	 */
	provider_for?: (id: string) => Provider | undefined;
	/**
	 * Ambient inputs for the cloud providers: credentials file existence, the
	 * home directory used to expand `~`, and the Vertex Application Default
	 * Credentials token source. Tests inject all three.
	 */
	cloud?: CloudAuthOverrides;
};

/**
 * Credential, sign-in and authorization operations for the catalogued and
 * registered providers. Storage is the caller's `CredentialStore`; this owns
 * no paths.
 */
export function create_auth(
	store: CredentialStore,
	entries: readonly CatalogEntry[],
	options: AuthOptions = {},
) {
	const index = index_entries(entries);
	const read_env = options.env ?? read_ambient_env;
	let flows: Promise<AuthFlows> | undefined;

	const require_flows = () =>
		(flows ??= options.flows
			? Promise.resolve(options.flows)
			: default_auth_flows(options.oauth_clients));

	const cloud_context: CloudAuthContext = {
		env: read_env,
		file_exists: options.cloud?.file_exists ?? default_file_exists,
		homedir: options.cloud?.homedir ?? default_homedir,
		access_token: options.cloud?.access_token ?? default_access_token,
	};

	/**
	 * Cloud providers resolve through `cloud-auth.ts`. A provider carrying its
	 * own api-key `resolve` hook keeps it, and every generic provider stays on
	 * the environment-key path below.
	 */
	function cloud_hooks_for(
		provider: Provider,
	): CloudAuthHooks | undefined {
		const method = provider.auth.apiKey;

		if (!method || method.resolve) return undefined;

		return cloud_auth_hooks(provider.id);
	}

	function find(id: string): IndexedProvider | undefined {
		const found = index.get(id);

		if (found) return found;

		const provider = options.provider_for?.(id);

		return provider ? { provider, env_keys: [] } : undefined;
	}

	function missing_credential(
		provider: Provider,
		env_keys: readonly string[],
	): AuthFailure {
		if (provider.auth.oauth && !provider.auth.apiKey)
			return auth_failure(
				'auth',
				`No credentials for ${provider.name}. Sign in to use it.`,
			);

		return auth_failure(
			'auth',
			env_keys.length
				? `No credentials for ${provider.name}. Sign in or set ${env_keys.join(' or ')}.`
				: `No credentials for ${provider.name}.`,
		);
	}

	async function read_credential(
		id: string,
		signal: AbortSignal,
	): Promise<Credential | undefined> {
		try {
			return await store.read(id, { signal });
		} catch (error) {
			signal.throwIfAborted();
			throw auth_failure(
				'auth',
				`Credential store read failed for ${id}.`,
				error,
			);
		}
	}

	async function derive(
		provider_id: string,
		flow: {
			authorize(credential: OAuthCredential): Promise<ModelAuth>;
		},
		credential: OAuthCredential,
	): Promise<ModelAuth> {
		try {
			return await flow.authorize(credential);
		} catch (error) {
			throw auth_failure(
				'oauth',
				`OAuth auth derivation failed for ${provider_id}.`,
				error,
			);
		}
	}

	/** Provider hooks win over the built-in flow for the same id. */
	function oauth_flows_for(provider: Provider) {
		const oauth = provider.auth.oauth;
		const fallback = () => require_flows();

		return {
			login(
				interaction: AuthInteraction,
				login_options?: AuthLoginOptions,
			) {
				if (oauth?.login)
					return oauth.login(interaction, login_options);

				return fallback().then((built_in) =>
					built_in.login(provider.id, interaction, login_options),
				);
			},
			refresh(
				this: void,
				id: string,
				credential: OAuthCredential,
				signal: AbortSignal,
			) {
				if (oauth?.refresh) return oauth.refresh(credential, signal);

				return fallback().then((built_in) =>
					built_in.refresh(id, credential, signal),
				);
			},
			authorize(credential: OAuthCredential) {
				if (oauth?.toAuth)
					return Promise.resolve(oauth.toAuth(credential));

				return fallback().then((built_in) =>
					built_in.authorize(provider.id, credential),
				);
			},
		};
	}

	/**
	 * Apply a cloud plan: derived api key and headers first, then the request's,
	 * and the request env over the provider env. A minted token authorizes with
	 * `Authorization` and never becomes an api key.
	 */
	function apply_cloud_plan(
		request: SimpleStreamOptions,
		plan: CloudAuthPlan,
		authorization: string | undefined,
	): AuthorizedRequest {
		const derived = authorization
			? { ...plan.auth.headers, Authorization: authorization }
			: plan.auth.headers;

		const headers = merge_headers(derived, request.headers);
		const env = merge_env(plan.env, request.env);
		const authorized: AuthorizedRequest = { ...request };
		const api_key = request.apiKey ?? plan.auth.apiKey;

		if (api_key) authorized.apiKey = api_key;

		if (headers) authorized.headers = headers;

		if (env) authorized.env = env;

		return authorized;
	}

	async function authorize_cloud(
		provider: Provider,
		hooks: CloudAuthHooks,
		credential: ApiKeyCredential | undefined,
		request: SimpleStreamOptions,
		signal: AbortSignal,
	): Promise<AuthorizedRequest> {
		let plan: CloudAuthPlan | undefined;

		try {
			plan = await hooks.resolve(
				credential,
				{
					...cloud_context,
					env: (name) =>
						request.env?.[name] ?? cloud_context.env(name),
				},
				signal,
			);
		} catch (error) {
			signal.throwIfAborted();
			throw auth_failure(
				'auth',
				`Cloud credential resolution failed for ${provider.id}.`,
				error,
			);
		}

		if (!plan)
			throw auth_failure('auth', hooks.missing(provider.name));

		let authorization: string | undefined;

		try {
			authorization = await cloud_authorization_header(
				plan,
				cloud_context,
				signal,
			);
		} catch (error) {
			signal.throwIfAborted();

			if (error instanceof MissingProviderSdk) throw error;
			throw auth_failure(
				'auth',
				`Application Default Credentials token failed for ${provider.name}.`,
				error,
			);
		}

		return apply_cloud_plan(request, plan, authorization);
	}

	async function check_auth(
		id: string,
	): Promise<AuthCheck | undefined> {
		const found = find(id);

		if (!found) return undefined;

		const { provider, env_keys } = found;

		const stored = await read_credential(
			id,
			operation_signal(undefined),
		);

		if (stored?.type === 'oauth')
			return provider.auth.oauth
				? { source: 'OAuth', type: 'oauth' }
				: undefined;

		const cloud = cloud_hooks_for(provider);

		if (cloud) {
			const signal = operation_signal(undefined);

			const credential =
				stored?.type === 'api_key' ? stored : undefined;

			let plan: CloudAuthPlan | undefined;

			try {
				plan = await cloud.resolve(credential, cloud_context, signal);
			} catch (error) {
				throw auth_failure(
					'auth',
					`Cloud credential check failed for ${provider.id}.`,
					error,
				);
			}

			// A check never mints a token: an existing ADC file is enough.
			return plan
				? { source: plan.source, type: 'api_key' }
				: undefined;
		}

		if (!provider.auth.apiKey) return undefined;

		if (stored?.type === 'api_key' && stored.key)
			return { source: 'stored credential', type: 'api_key' };

		const resolved = await provider.auth.apiKey.resolve?.();

		if (resolved) return { source: resolved.source, type: 'api_key' };
		const ambient = env_api_key(env_keys, undefined, read_env);

		return ambient
			? { source: ambient.source, type: 'api_key' }
			: undefined;
	}

	async function login(
		id: string,
		type: AuthType,
		interaction: AuthInteraction,
		login_options?: AuthLoginOptions,
	): Promise<void> {
		const signal = operation_signal(interaction.signal);
		signal.throwIfAborted();

		const found = find(id);

		if (!found)
			throw auth_failure('provider', `Unknown provider: ${id}`);

		const { provider } = found;

		if (type !== 'api_key' && type !== 'oauth')
			throw auth_failure(
				'auth',
				`${provider.name} does not support ${String(type)} login`,
			);

		let credential: Credential;

		if (type === 'api_key') {
			const method = provider.auth.apiKey;
			const cloud = cloud_hooks_for(provider);

			if (!method)
				throw auth_failure(
					'auth',
					`${provider.name} does not support api_key login`,
				);

			if (cloud) {
				// Multi-step sign-in: the provider asks for the ids or the source it
				// needs and returns the credential to store.
				credential = await race_with_abort_signal(
					cloud.login({ ...interaction, signal }, signal),
					signal,
				);

				signal.throwIfAborted();
			} else {
				const entered = (
					await race_with_abort_signal(
						interaction.prompt({
							type: 'secret',
							message: `Enter ${method.name}`,
							signal,
						}),
						signal,
					)
				).trim();

				signal.throwIfAborted();

				credential = entered
					? { type: 'api_key', key: entered }
					: { type: 'api_key' };
			}
		} else {
			if (!provider.auth.oauth)
				throw auth_failure(
					'auth',
					`${provider.name} does not support oauth login`,
				);

			const oauth = oauth_flows_for(provider);

			const value = await race_with_abort_signal(
				oauth.login({ ...interaction, signal }, login_options),
				signal,
			);

			signal.throwIfAborted();

			credential = { ...value, type: 'oauth' };
		}

		try {
			await store.modify(id, async () => credential, { signal });
		} catch (error) {
			signal.throwIfAborted();
			throw auth_failure(
				'auth',
				`Credential store modify failed for ${id}.`,
				error,
			);
		}
	}

	async function logout(id: string): Promise<void> {
		try {
			await store.delete(id);
		} catch (error) {
			throw auth_failure(
				'auth',
				`Credential store delete failed for ${id}.`,
				error,
			);
		}
	}

	async function authorize(
		id: string,
		request: SimpleStreamOptions,
	): Promise<AuthorizedRequest> {
		const signal = operation_signal(request.signal);

		signal.throwIfAborted();

		const found = find(id);

		if (!found)
			throw auth_failure('provider', `Unknown provider: ${id}`);

		const { provider, env_keys } = found;
		const method = provider.auth.apiKey;
		const cloud = cloud_hooks_for(provider);

		// An explicit key wins; custom providers may carry their own auth. A cloud
		// provider still resolves around that key, which supplies the account ids
		// and project values the request needs.
		if (request.apiKey) {
			if (cloud)
				return authorize_cloud(
					provider,
					cloud,
					{ type: 'api_key', key: request.apiKey, env: request.env },
					request,
					signal,
				);

			return request;
		}

		const stored = await read_credential(id, signal);

		if (stored?.type === 'oauth') {
			if (!provider.auth.oauth)
				throw auth_failure(
					'auth',
					`${provider.name} has a stored OAuth credential but no OAuth sign-in.`,
				);

			const oauth = oauth_flows_for(provider);
			let credential = stored;

			if (credential_needs_refresh(credential)) {
				const refreshed = await refresh_stored_oauth(
					store,
					id,
					oauth.refresh,
					credential_needs_refresh,
					signal,
				);

				if (!refreshed)
					throw auth_failure(
						'auth',
						`Signed out of ${provider.name} meanwhile. Sign in again.`,
					);

				credential = refreshed;
			}

			const derived = await derive(id, oauth, credential);

			return apply_model_auth(request, derived);
		}

		if (cloud)
			return authorize_cloud(
				provider,
				cloud,
				stored?.type === 'api_key' ? stored : undefined,
				request,
				signal,
			);

		if (stored?.type === 'api_key') {
			if (!method)
				throw auth_failure(
					'auth',
					`${provider.name} has a stored API key but no API key auth.`,
				);

			const key =
				stored.key ||
				env_api_key(env_keys, request.env, read_env)?.key;

			if (!key) throw missing_credential(provider, env_keys);

			const env = merge_env(stored.env, request.env);

			const authorized: AuthorizedRequest = {
				...request,
				apiKey: key,
			};

			if (env) authorized.env = env;

			return authorized;
		}

		// Keyless providers need no credential; ambient ones (AWS profile,
		// Application Default Credentials) are resolved by the adapter, never
		// by treating a path or profile id as a key.
		if (!method && !provider.auth.oauth) return request;
		const resolved = await method?.resolve?.();

		if (resolved) return apply_model_auth(request, resolved.auth);

		if (method && !env_keys.length) return request;

		if (!method) throw missing_credential(provider, env_keys);

		const ambient = env_api_key(env_keys, request.env, read_env);

		if (!ambient) throw missing_credential(provider, env_keys);

		return { ...request, apiKey: ambient.key };
	}

	return { check_auth, login, logout, authorize };
}
