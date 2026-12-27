import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import type {
	AuthFlows,
	AuthLoginOptions,
	AuthorizedRequest,
} from './auth.ts';
import {
	InMemoryCredentialStore,
	auth_failure,
	create_auth,
	default_auth_flows,
	refresh_stored_oauth,
} from './auth.ts';
import type { CatalogEntry } from './catalog.ts';
import type {
	AuthEvent,
	AuthInteraction,
	AuthPrompt,
	AuthType,
	Credential,
	CredentialStore,
	Model,
	ModelAuth,
	OAuthCredential,
	OAuthToAuthFunction,
	Provider,
} from './types.ts';

const HOUR = 3_600_000;

function provider(shape: {
	id: string;
	name: string;
	auth: Provider['auth'];
	baseUrl?: string;
}): Provider {
	return {
		...shape,
		getModels: (): Model[] => [],
	};
}

function entry(
	shape: Provider,
	env_keys: string[] = [],
): CatalogEntry {
	return { provider: shape, classifiers: [], env_keys };
}

function catalog_entries(): CatalogEntry[] {
	return [
		entry(
			provider({
				id: 'alpha',
				name: 'Alpha',
				auth: { apiKey: { name: 'Alpha API key', login: true } },
			}),
			['SVARNESS_PROOF_ALPHA_KEY'],
		),
		entry(
			provider({
				id: 'beta',
				name: 'Beta',
				auth: {
					oauth: {
						name: 'Beta (subscription)',
						loginLabel: 'Sign in with Beta',
					},
				},
			}),
		),
		entry(
			provider({
				id: 'bedrock-like',
				name: 'Bedrock-like',
				auth: { apiKey: { name: 'AWS credentials or bearer token' } },
			}),
		),
		entry(
			provider({
				id: 'keyless',
				name: 'Keyless',
				auth: {},
			}),
		),
	];
}

type Typed = {
	prompts: AuthPrompt[];
	events: AuthEvent[];
	interaction: AuthInteraction;
};

function typing(value: string, signal?: AbortSignal): Typed {
	const prompts: AuthPrompt[] = [];
	const events: AuthEvent[] = [];

	return {
		prompts,
		events,
		interaction: {
			signal,
			async prompt(prompt) {
				prompts.push(prompt);

				return value;
			},
			notify(event) {
				events.push(event);
			},
		},
	};
}

function oauth_credential(
	overrides: Partial<OAuthCredential> = {},
): OAuthCredential {
	return {
		type: 'oauth',
		access: 'access-old',
		refresh: 'refresh-old',
		expires: Date.now() + HOUR,
		...overrides,
	};
}

type FakeFlows = {
	calls: { login: number; refresh: number; authorize: number };
	flows: AuthFlows;
	login_options: unknown[];
};

/** Built-in flow doubles backed by synthetic tokens: no network, no secrets. */
function flows(
	overrides: {
		refresh?: (
			id: string,
			credential: OAuthCredential,
			signal: AbortSignal,
		) => Promise<OAuthCredential>;
		authorize?: (
			id: string,
			credential: OAuthCredential,
		) => ModelAuth;
	} = {},
): FakeFlows {
	const calls = { login: 0, refresh: 0, authorize: 0 };
	const login_options: unknown[] = [];

	const built_in: AuthFlows = {
		async login(
			id: string,
			_interaction: AuthInteraction,
			options?: AuthLoginOptions,
		) {
			calls.login += 1;
			login_options.push(options);

			return oauth_credential({ access: 'access-login', id });
		},
		async refresh(
			id: string,
			credential: OAuthCredential,
			signal: AbortSignal,
		) {
			calls.refresh += 1;

			if (overrides.refresh)
				return overrides.refresh(id, credential, signal);

			return oauth_credential({
				access: 'access-fresh',
				refresh: 'refresh-rotated',
			});
		},
		async authorize(id: string, credential: OAuthCredential) {
			calls.authorize += 1;

			if (overrides.authorize)
				return overrides.authorize(id, credential);

			return {
				apiKey: credential.access,
				headers: { 'x-oauth-provider': id },
			};
		},
	};

	return { calls, flows: built_in, login_options };
}

async function wait_until(condition: () => boolean) {
	for (let attempt = 0; attempt < 500; attempt += 1) {
		if (condition()) return;
		await new Promise((resolve) => setTimeout(resolve, 1));
	}

	throw new Error('condition never became true');
}

function store_with(seed: Record<string, Credential> = {}) {
	const store = new InMemoryCredentialStore();

	return { store, seed };
}

async function seed_store(
	store: CredentialStore,
	id: string,
	value: Credential,
) {
	await store.modify(id, async () => value);
}

void test('the in-memory store reads, lists and deletes without exposing secrets', async () => {
	const store = new InMemoryCredentialStore();

	assert.equal(await store.read('alpha'), undefined);

	await store.modify('alpha', async () => ({
		type: 'api_key',
		key: 'sk-proof-alpha',
	}));

	assert.deepEqual(await store.list(), [
		{ providerId: 'alpha', type: 'api_key' },
	]);
	assert.deepEqual(await store.read('alpha'), {
		type: 'api_key',
		key: 'sk-proof-alpha',
	});

	await store.delete('alpha');
	await store.delete('alpha');

	assert.equal(await store.read('alpha'), undefined);
	assert.deepEqual(await store.list(), []);
});

void test('a modify that returns undefined leaves the entry unchanged', async () => {
	const store = new InMemoryCredentialStore();

	const stored: Credential = {
		type: 'api_key',
		key: 'sk-proof-keep',
	};

	await store.modify('alpha', async () => stored);

	assert.deepEqual(
		await store.modify('alpha', async () => undefined),
		stored,
	);
	assert.deepEqual(await store.read('alpha'), stored);
});

void test('per-provider writes serialize, so concurrent read-modify-writes add up', async () => {
	const store = new InMemoryCredentialStore();

	const bump = () =>
		store.modify('alpha', async (current) => {
			const count = Number(
				current?.type === 'api_key' ? (current.key ?? '0') : '0',
			);

			await new Promise((resolve) => setTimeout(resolve, 0));

			return { type: 'api_key', key: String(count + 1) };
		});

	await Promise.all(Array.from({ length: 20 }, bump));

	assert.deepEqual(await store.read('alpha'), {
		type: 'api_key',
		key: '20',
	});

	await store.modify('beta', async () => ({
		type: 'api_key',
		key: 'b',
	}));

	assert.deepEqual(await store.read('beta'), {
		type: 'api_key',
		key: 'b',
	});
});

void test('a caller aborted while queued rejects at once and writes nothing', async () => {
	const store = new InMemoryCredentialStore();
	let release: () => void = () => {};

	const blocking = store.modify('alpha', async () => {
		await new Promise<void>((resolve) => {
			release = resolve;
		});

		return { type: 'api_key', key: 'sk-proof-first' };
	});

	const controller = new AbortController();

	const queued = store.modify(
		'alpha',
		async () => ({ type: 'api_key', key: 'sk-proof-second' }),
		{ signal: controller.signal },
	);

	controller.abort(new Error('proof cancel'));

	await assert.rejects(queued, /proof cancel/);
	release();
	await blocking;

	assert.deepEqual(await store.read('alpha'), {
		type: 'api_key',
		key: 'sk-proof-first',
	});
});

void test('an API-key login is stored, reported and used for the request', async () => {
	const { store } = store_with();
	const fake = flows();

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	const typed = typing('  sk-proof-entered  ');

	assert.equal(await auth.check_auth('alpha'), undefined);

	await auth.login('alpha', 'api_key', typed.interaction);

	assert.equal(typed.prompts[0].type, 'secret');
	assert.match(typed.prompts[0].message, /Alpha API key/);
	assert.deepEqual(await store.read('alpha'), {
		type: 'api_key',
		key: 'sk-proof-entered',
	});
	assert.deepEqual(await auth.check_auth('alpha'), {
		source: 'stored credential',
		type: 'api_key',
	});
	assert.deepEqual(await auth.authorize('alpha', {}), {
		apiKey: 'sk-proof-entered',
	});

	await auth.logout('alpha');

	assert.equal(await store.read('alpha'), undefined);
	assert.equal(await auth.check_auth('alpha'), undefined);
});

void test('login refuses providers and methods that do not exist', async () => {
	const auth = create_auth(store_with().store, catalog_entries(), {
		flows: flows().flows,
	});

	await assert.rejects(
		auth.login('nope', 'api_key', typing('sk').interaction),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'provider');
			assert.match(error.message, /Unknown provider: nope/);

			return true;
		},
	);
	await assert.rejects(
		auth.login('beta', 'api_key', typing('sk').interaction),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'auth');
			assert.match(error.message, /does not support api_key login/);

			return true;
		},
	);
	await assert.rejects(
		auth.login('alpha', 'oauth', typing('sk').interaction),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'auth');
			assert.match(error.message, /does not support oauth login/);

			return true;
		},
	);
	// SAFETY: the login panel must reject a method the `AuthType` union does not
	// declare, so this test hands the collection one on purpose.
	await assert.rejects(
		auth.login('alpha', 'none' as AuthType, typing('sk').interaction),
		/does not support none login/,
	);
});

void test('an OAuth login stores the returned credential once, extras kept', async () => {
	const { store } = store_with();
	const fake = flows();

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	const typed = typing('unused');

	await auth.login('beta', 'oauth', typed.interaction, {
		agentName: 'svarness',
		client_id: 'proof-client',
		callback_port: 53682,
	});

	assert.equal(fake.calls.login, 1);
	assert.deepEqual(fake.login_options[0], {
		agentName: 'svarness',
		client_id: 'proof-client',
		callback_port: 53682,
	});
	assert.deepEqual(typed.events, []);

	const stored = await store.read('beta');

	assert.equal(stored?.type, 'oauth');
	assert.equal(
		stored?.type === 'oauth' ? stored.access : undefined,
		'access-login',
	);
	assert.deepEqual(await auth.check_auth('beta'), {
		source: 'OAuth',
		type: 'oauth',
	});
});

void test('a provider login hook is used instead of the built-in flow', async () => {
	const { store } = store_with();
	const fake = flows();
	const seen: unknown[] = [];

	const registered = provider({
		id: 'custom-oauth',
		name: 'Custom OAuth',
		auth: {
			oauth: {
				name: 'Custom',
				async login(_interaction, options) {
					seen.push(options);

					return oauth_credential({ access: 'access-custom' });
				},
				toAuth: async (credential) => ({ apiKey: credential.access }),
			},
		},
	});

	const auth = create_auth(store, [], {
		flows: fake.flows,
		provider_for: (id) =>
			id === 'custom-oauth' ? registered : undefined,
	});

	await auth.login(
		'custom-oauth',
		'oauth',
		typing('unused').interaction,
		{
			agentName: 'svarness',
		},
	);

	assert.equal(fake.calls.login, 0);
	assert.deepEqual(seen, [{ agentName: 'svarness' }]);
	assert.equal((await store.read('custom-oauth'))?.type, 'oauth');
	assert.deepEqual(await auth.authorize('custom-oauth', {}), {
		apiKey: 'access-custom',
	});
});

function auth_with_ambient_key(t: TestContext) {
	t.after(() => {
		delete process.env.SVARNESS_PROOF_ALPHA_KEY;
	});
	process.env.SVARNESS_PROOF_ALPHA_KEY = 'sk-proof-ambient';

	const { store } = store_with();

	const auth = create_auth(store, catalog_entries(), {
		flows: flows().flows,
	});

	return { auth, store };
}

void test('an environment key resolves when nothing is stored and is labelled by name', async (t) => {
	const { auth } = auth_with_ambient_key(t);

	assert.deepEqual(await auth.check_auth('alpha'), {
		source: 'SVARNESS_PROOF_ALPHA_KEY',
		type: 'api_key',
	});
	assert.deepEqual(await auth.authorize('alpha', {}), {
		apiKey: 'sk-proof-ambient',
	});
	assert.deepEqual(
		await auth.authorize('alpha', {
			env: { SVARNESS_PROOF_ALPHA_KEY: 'sk-proof-overlay' },
		}),
		{
			apiKey: 'sk-proof-overlay',
			env: { SVARNESS_PROOF_ALPHA_KEY: 'sk-proof-overlay' },
		},
	);
});

void test('nothing stored and no environment key rejects and names the way out', async (t) => {
	t.after(() => {
		delete process.env.SVARNESS_PROOF_ALPHA_KEY;
	});
	delete process.env.SVARNESS_PROOF_ALPHA_KEY;

	const auth = create_auth(store_with().store, catalog_entries(), {
		flows: flows().flows,
	});

	await assert.rejects(
		auth.authorize('alpha', {}),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'auth');
			assert.match(error.message, /No credentials for Alpha/);
			assert.match(error.message, /SVARNESS_PROOF_ALPHA_KEY/);

			return true;
		},
	);
	await assert.rejects(
		auth.authorize('beta', {}),
		/No credentials for Beta. Sign in to use it./,
	);
});

void test('a stored credential owns the provider over the environment', async (t) => {
	const { auth, store } = auth_with_ambient_key(t);

	await seed_store(store, 'alpha', {
		type: 'api_key',
		key: 'sk-proof-stored',
		env: { ALPHA_ACCOUNT_ID: 'account-proof' },
	});

	assert.deepEqual(await auth.authorize('alpha', {}), {
		apiKey: 'sk-proof-stored',
		env: { ALPHA_ACCOUNT_ID: 'account-proof' },
	});
	assert.deepEqual(
		await auth.authorize('alpha', {
			env: { ALPHA_ACCOUNT_ID: 'account-caller' },
		}),
		{
			apiKey: 'sk-proof-stored',
			env: { ALPHA_ACCOUNT_ID: 'account-caller' },
		},
	);
});

void test('a stored API key with no key falls back to the environment', async (t) => {
	const { auth, store } = auth_with_ambient_key(t);

	await seed_store(store, 'alpha', { type: 'api_key' });

	assert.deepEqual(await auth.authorize('alpha', {}), {
		apiKey: 'sk-proof-ambient',
	});
	assert.deepEqual(await auth.check_auth('alpha'), {
		source: 'SVARNESS_PROOF_ALPHA_KEY',
		type: 'api_key',
	});
});

void test('an empty login is stored as no key and still resolves from the environment', async (t) => {
	const { auth, store } = auth_with_ambient_key(t);

	await auth.login('alpha', 'api_key', typing('   ').interaction);

	assert.deepEqual(await store.read('alpha'), { type: 'api_key' });
	assert.deepEqual(await auth.authorize('alpha', {}), {
		apiKey: 'sk-proof-ambient',
	});

	await auth.logout('alpha');
	process.env.SVARNESS_PROOF_ALPHA_KEY = '';
});

void test('a credential without a matching method never falls back to the environment', async (t) => {
	const { auth, store } = auth_with_ambient_key(t);

	await seed_store(store, 'beta', {
		type: 'api_key',
		key: 'sk-proof-beta',
	});

	assert.equal(await auth.check_auth('beta'), undefined);
	await assert.rejects(auth.authorize('beta', {}), /no API key auth/);

	await store.delete('beta');
	await seed_store(store, 'alpha', oauth_credential());

	assert.equal(await auth.check_auth('alpha'), undefined);
	await assert.rejects(
		auth.authorize('alpha', {}),
		/no OAuth sign-in/,
	);
});

void test('ambient and keyless providers pass the request through untouched', async () => {
	const auth = create_auth(store_with().store, catalog_entries(), {
		flows: flows().flows,
	});

	// No env keys: AWS profile or ADC is the adapter's business, never a key.
	assert.deepEqual(await auth.authorize('bedrock-like', {}), {});
	assert.deepEqual(await auth.authorize('keyless', {}), {});
	assert.equal(await auth.check_auth('bedrock-like'), undefined);
	assert.equal(await auth.check_auth('keyless'), undefined);
});

void test('an explicit api key wins and the store is never read for it', async () => {
	let reads = 0;

	const store: CredentialStore = {
		async read() {
			reads += 1;

			return undefined;
		},
		async list() {
			return [];
		},
		async modify() {
			return undefined;
		},
		async delete() {},
	};

	const auth = create_auth(store, catalog_entries(), {
		flows: flows().flows,
	});

	assert.deepEqual(
		await auth.authorize('alpha', { apiKey: 'sk-proof-explicit' }),
		{ apiKey: 'sk-proof-explicit' },
	);
	assert.equal(reads, 0);
});

void test('an unknown provider is an error, not a silent request', async () => {
	const auth = create_auth(store_with().store, catalog_entries(), {
		flows: flows().flows,
	});

	assert.equal(await auth.check_auth('nope'), undefined);
	await assert.rejects(
		auth.authorize('nope', {}),
		(error: { code?: string }) => error.code === 'provider',
	);
});

void test('a valid OAuth credential authorizes without refreshing', async () => {
	const { store } = store_with();
	const fake = flows();

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	await seed_store(store, 'beta', oauth_credential());

	assert.deepEqual(
		await auth.authorize('beta', {
			headers: { 'x-caller': 'proof' },
		}),
		{
			headers: {
				'x-oauth-provider': 'beta',
				'x-caller': 'proof',
			},
			apiKey: 'access-old',
		},
	);
	assert.equal(fake.calls.refresh, 0);
});

void test('a request header can override or suppress a derived auth header', async () => {
	const { store } = store_with();

	const auth = create_auth(store, catalog_entries(), {
		flows: flows().flows,
	});

	await seed_store(store, 'beta', oauth_credential());

	assert.deepEqual(
		await auth.authorize('beta', {
			headers: { 'x-oauth-provider': null, 'x-extra': 'proof' },
		}),
		{
			headers: { 'x-oauth-provider': null, 'x-extra': 'proof' },
			apiKey: 'access-old',
		},
	);
});

void test('a headers-only toAuth result carries no api key', async () => {
	const { store } = store_with();

	const toAuth: OAuthToAuthFunction = async () => ({
		headers: { Authorization: 'Bearer proof-token' },
	});

	const auth = create_auth(
		store,
		[
			entry(
				provider({
					id: 'headers-only',
					name: 'Headers Only',
					auth: { oauth: { name: 'Headers only', toAuth } },
				}),
			),
		],
		{ flows: flows().flows },
	);

	await seed_store(store, 'headers-only', oauth_credential());

	assert.deepEqual(await auth.authorize('headers-only', {}), {
		headers: { Authorization: 'Bearer proof-token' },
	});
});

void test('a flow baseUrl override is returned for the runtime to apply', async () => {
	const { store } = store_with();

	const auth = create_auth(
		store,
		[
			entry(
				provider({
					id: 'copilot-like',
					name: 'Copilot-like',
					baseUrl: 'https://api.example.test',
					auth: {
						oauth: {
							name: 'Copilot-like',
							toAuth: async (credential) => ({
								apiKey: credential.access,
								baseUrl: 'https://proxy.example.test',
							}),
						},
					},
				}),
			),
		],
		{ flows: flows().flows },
	);

	await seed_store(store, 'copilot-like', oauth_credential());

	// A caller may set a base URL the request contract does not declare; the
	// flow's own override still has to win.
	const caller_request: AuthorizedRequest = {
		baseUrl: 'https://caller.example.test',
	};

	const authorized = await auth.authorize(
		'copilot-like',
		caller_request,
	);

	assert.equal(authorized.apiKey, 'access-old');
	assert.equal(authorized.baseUrl, 'https://proxy.example.test');
});

void test('an expiring OAuth credential is refreshed and persisted once per window', async () => {
	const { store } = store_with();
	const fake = flows();

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	await seed_store(
		store,
		'beta',
		oauth_credential({ expires: Date.now() - 1 }),
	);

	assert.equal(
		(await auth.authorize('beta', {})).apiKey,
		'access-fresh',
	);
	assert.equal(fake.calls.refresh, 1);

	const stored = await store.read('beta');

	assert.equal(stored?.type, 'oauth');
	assert.equal(
		stored?.type === 'oauth' ? stored.refresh : undefined,
		'refresh-rotated',
	);

	await auth.authorize('beta', {});

	assert.equal(fake.calls.refresh, 1);
});

async function pending_refresh() {
	const { store } = store_with();
	const started = Promise.withResolvers<void>();
	const pending = Promise.withResolvers<OAuthCredential>();

	const fake = flows({
		refresh() {
			started.resolve();

			return pending.promise;
		},
	});

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	await seed_store(
		store,
		'beta',
		oauth_credential({ expires: Date.now() - 1 }),
	);

	return {
		auth,
		store,
		calls: fake.calls,
		started: started.promise,
		release_refresh: pending.resolve,
	};
}

void test('concurrent requests refresh an expiring credential once', async () => {
	const { auth, calls, started, release_refresh } =
		await pending_refresh();

	const first = auth.authorize('beta', {});
	const second = auth.authorize('beta', {});

	await started;
	release_refresh(
		oauth_credential({
			access: 'access-fresh',
			refresh: 'refresh-rotated',
		}),
	);

	const results = await Promise.all([first, second]);

	assert.equal(calls.refresh, 1);
	assert.deepEqual(
		results.map((result) => result.apiKey),
		['access-fresh', 'access-fresh'],
	);
});

void test('the provider refresh hook is used and counted once for concurrent requests', async () => {
	const { store } = store_with();
	let rotations = 0;
	let release: (value: OAuthCredential) => void = () => {};

	const registered = provider({
		id: 'rotating',
		name: 'Rotating',
		auth: {
			oauth: {
				name: 'Rotating',
				async refresh(current) {
					rotations += 1;

					return new Promise((resolve) => {
						release = (next) => resolve({ ...current, ...next });
					});
				},
				toAuth: async (value) => ({ apiKey: value.access }),
			},
		},
	});

	const fake = flows();

	const auth = create_auth(store, [], {
		flows: fake.flows,
		provider_for: (id) =>
			id === 'rotating' ? registered : undefined,
	});

	await seed_store(
		store,
		'rotating',
		oauth_credential({ expires: 0 }),
	);

	const first = auth.authorize('rotating', {});
	const second = auth.authorize('rotating', {});

	await wait_until(() => rotations === 1);
	release(
		oauth_credential({
			access: 'access-fresh',
			refresh: 'refresh-rotated',
		}),
	);

	assert.deepEqual(
		(await Promise.all([first, second])).map(
			(result) => result.apiKey,
		),
		['access-fresh', 'access-fresh'],
	);
	assert.equal(rotations, 1);
	assert.equal(fake.calls.refresh, 0);
});

void test('a caller aborted while waiting for the refresh lock rejects without refreshing', async () => {
	const { auth, calls, started, release_refresh } =
		await pending_refresh();

	const first = auth.authorize('beta', {});

	await started;

	const controller = new AbortController();

	const second = auth.authorize('beta', {
		signal: controller.signal,
	});

	controller.abort(new Error('proof abort'));

	await assert.rejects(second, /proof abort/);

	release_refresh(oauth_credential({ access: 'access-fresh' }));

	assert.equal((await first).apiKey, 'access-fresh');
	assert.equal(calls.refresh, 1);
});

void test('a rotated token is persisted even when the caller aborts mid-refresh', async () => {
	const { auth, store, started, release_refresh } =
		await pending_refresh();

	const controller = new AbortController();

	const request = auth.authorize('beta', {
		signal: controller.signal,
	});

	await started;
	controller.abort(new Error('proof abort'));
	release_refresh(
		oauth_credential({
			access: 'access-fresh',
			refresh: 'refresh-rotated',
		}),
	);

	await request;

	const stored = await store.read('beta');

	assert.equal(stored?.type, 'oauth');
	assert.equal(
		stored?.type === 'oauth' ? stored.refresh : undefined,
		'refresh-rotated',
	);
});

void test('a failed refresh keeps the credential, reports it and retries next request', async () => {
	let attempts = 0;
	const { store } = store_with();

	const fake = flows({
		async refresh() {
			attempts += 1;
			throw new Error('invalid_grant');
		},
	});

	const auth = create_auth(store, catalog_entries(), {
		flows: fake.flows,
	});

	await seed_store(
		store,
		'beta',
		oauth_credential({ expires: Date.now() - 1 }),
	);

	await assert.rejects(
		auth.authorize('beta', {}),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'oauth');
			assert.match(error.message, /OAuth refresh failed for beta/);

			return true;
		},
	);
	assert.equal((await store.read('beta'))?.type, 'oauth');
	assert.equal(attempts, 1);

	await assert.rejects(
		auth.authorize('beta', {}),
		/OAuth refresh failed/,
	);
	assert.equal(attempts, 2);
});

void test('a credential removed while refreshing reports the sign-out', async () => {
	const vanished: CredentialStore = {
		async read() {
			return oauth_credential({ expires: Date.now() - 1 });
		},
		async list() {
			return [];
		},
		async modify(_id, change) {
			return change(undefined);
		},
		async delete() {},
	};

	const auth = create_auth(vanished, catalog_entries(), {
		flows: flows().flows,
	});

	await assert.rejects(
		auth.authorize('beta', {}),
		/Signed out of Beta meanwhile. Sign in again./,
	);
});

void test('refresh_stored_oauth re-checks under the lock and skips a fresh credential', async () => {
	const { store } = store_with();
	let refreshes = 0;

	await seed_store(store, 'beta', oauth_credential());

	const refreshed = await refresh_stored_oauth(
		store,
		'beta',
		async () => {
			refreshes += 1;

			return oauth_credential({ access: 'access-unexpected' });
		},
		() => false,
		new AbortController().signal,
	);

	assert.equal(refreshes, 0);
	assert.equal(
		refreshed?.type === 'oauth' ? refreshed.access : undefined,
		'access-old',
	);

	const missing = await refresh_stored_oauth(
		store,
		'gamma',
		async () => {
			refreshes += 1;

			return oauth_credential();
		},
		() => true,
		new AbortController().signal,
	);

	assert.equal(refreshes, 0);
	assert.equal(missing, undefined);
});

void test('a store failure during refresh is reported as an auth failure', async () => {
	const failing: CredentialStore = {
		async read() {
			return oauth_credential({ expires: Date.now() - 1 });
		},
		async list() {
			return [];
		},
		async modify() {
			throw new Error('disk on fire');
		},
		async delete() {},
	};

	const auth = create_auth(failing, catalog_entries(), {
		flows: flows().flows,
	});

	await assert.rejects(
		auth.authorize('beta', {}),
		(error: { code?: string; message: string }) => {
			assert.equal(error.code, 'auth');
			assert.match(
				error.message,
				/Credential store modify failed for beta/,
			);

			return true;
		},
	);
});

void test('the built-in flows load and authorise provider ids offline', async () => {
	const built_in = await default_auth_flows();

	assert.equal(built_in.login instanceof Function, true);
	assert.equal(built_in.refresh instanceof Function, true);
	assert.equal(built_in.authorize instanceof Function, true);

	const { store } = store_with();

	const auth = create_auth(store, [
		entry(
			provider({
				id: 'kimi-coding',
				name: 'Kimi',
				auth: { oauth: { name: 'Kimi Code' } },
			}),
		),
		entry(
			provider({
				id: 'openrouter',
				name: 'OpenRouter',
				auth: { oauth: { name: 'OpenRouter' } },
			}),
		),
		entry(
			provider({
				id: 'github-copilot',
				name: 'Copilot',
				auth: { oauth: { name: 'Copilot' } },
			}),
		),
	]);

	await seed_store(
		store,
		'kimi-coding',
		oauth_credential({ access: 'proof-kimi' }),
	);
	await seed_store(
		store,
		'openrouter',
		oauth_credential({ access: 'proof-openrouter' }),
	);
	await seed_store(
		store,
		'github-copilot',
		oauth_credential({
			access: 'proof-token;proxy-ep=proxy.enterprise.example',
		}),
	);

	// Headers-only flow: no api key at all.
	assert.deepEqual(await auth.authorize('kimi-coding', {}), {
		headers: { Authorization: 'Bearer proof-kimi' },
	});
	assert.deepEqual(await auth.authorize('openrouter', {}), {
		apiKey: 'proof-openrouter',
	});

	const copilot = await auth.authorize('github-copilot', {});

	assert.equal(
		copilot.apiKey,
		'proof-token;proxy-ep=proxy.enterprise.example',
	);
	assert.equal(copilot.baseUrl, 'https://api.enterprise.example');
});

void test('an id with no built-in flow reports the gap instead of substituting', async () => {
	const { store } = store_with();

	const auth = create_auth(store, [
		entry(
			provider({
				id: 'beta',
				name: 'Beta',
				auth: { oauth: { name: 'Beta' } },
			}),
		),
	]);

	await seed_store(
		store,
		'beta',
		oauth_credential({ expires: Date.now() - 1 }),
	);

	await assert.rejects(
		auth.authorize('beta', {}),
		(error: { code?: string; message: string; cause?: unknown }) => {
			assert.equal(error.code, 'oauth');
			assert.match(error.message, /OAuth refresh failed for beta/);
			assert.ok(error.cause instanceof Error);
			assert.match(error.cause.message, /no OAuth sign-in here/);

			return true;
		},
	);

	await store.delete('beta');
	await seed_store(store, 'beta', oauth_credential());

	await assert.rejects(
		auth.authorize('beta', {}),
		(error: { code?: string; message: string; cause?: unknown }) => {
			assert.equal(error.code, 'oauth');
			assert.match(
				error.message,
				/OAuth auth derivation failed for beta/,
			);
			assert.ok(error.cause instanceof Error);
			assert.match(error.cause.message, /no OAuth sign-in here/);

			return true;
		},
	);
});

void test('auth failures carry a category the collection can map', () => {
	const failure = auth_failure(
		'oauth',
		'proof message',
		new Error('cause'),
	);

	assert.equal(failure.code, 'oauth');
	assert.equal(failure.message, 'proof message');
	assert.ok(failure.cause instanceof Error);
	assert.equal(failure.cause.message, 'cause');
});
