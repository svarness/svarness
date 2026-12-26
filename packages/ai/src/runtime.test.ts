import assert from 'node:assert/strict';
import test from 'node:test';
import { InMemoryCredentialStore } from './auth.ts';
import { catalog } from './catalog.ts';
import type { ModelsOptions } from './runtime.ts';
import { builtin_models, Models } from './runtime.ts';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	AssistantStream,
	AuthInteraction,
	ClassifierContext,
	ClassifierModel,
	Context,
	Model,
	OAuthCredential,
	Provider,
	SimpleStreamOptions,
} from './types.ts';

import { probe_model } from './fixtures.ts';

function probe_reply(model: Model, text: string): AssistantMessage {
	return {
		role: 'assistant',
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [{ type: 'text', text }],
		usage: {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 2,
			cost: {
				input: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				total: 0,
			},
		},
		stopReason: 'stop',
		timestamp: Date.now(),
	};
}

type ProbeOptions = {
	provider?: Partial<Provider>;
	model?: Partial<Model>;
	/** Records the options each request was authorized with. */
	seen?: SimpleStreamOptions[];
	text?: string;
};

type Probe = {
	provider: Provider;
	model: Model;
	seen: SimpleStreamOptions[];
};

function probe_provider(options: ProbeOptions = {}): Probe {
	const model = probe_model(options.model);
	const seen = options.seen ?? [];

	const provider: Provider = {
		id: 'probe',
		name: 'Probe',
		auth: { apiKey: { name: 'Probe key' } },
		getModels: () => [model],
		streamSimple(
			request_model: Model,
			_context: Context,
			request_options: SimpleStreamOptions = {},
		): AssistantStream {
			seen.push(request_options);

			const reply = probe_reply(request_model, options.text ?? 'ok');

			const events: AssistantMessageEvent[] = [
				{ type: 'start', partial: reply },
				{ type: 'done', reason: 'stop', message: reply },
			];

			return {
				async *[Symbol.asyncIterator]() {
					yield* events;
				},
				result: async () => reply,
			};
		},
		...options.provider,
	};

	return { provider, model, seen };
}

function read(stream: AssistantStream) {
	const events: AssistantMessageEvent[] = [];

	const iterate = (async () => {
		for await (const event of stream) events.push(event);

		return events;
	})();

	return { events: iterate, result: stream.result() };
}

function typing(...answers: string[]): AuthInteraction {
	return {
		async prompt() {
			return answers.shift() ?? '';
		},
		notify() {},
	};
}

const seeded_store = async (
	provider_id: string,
	credential: OAuthCredential | { type: 'api_key'; key: string },
) => {
	const store = new InMemoryCredentialStore();

	await store.modify(provider_id, async () => credential);

	return store;
};

void test('the catalog is exposed as providers with chat models in order', () => {
	const models = builtin_models();
	const entries = catalog();

	assert.deepEqual(
		models.get_providers().map((provider) => provider.id),
		entries.map((entry) => entry.provider.id),
	);
	assert.equal(models.get_provider('anthropic')?.name, 'Anthropic');
	assert.equal(models.get_provider('nope'), undefined);

	const chat = models.get_models('anthropic');

	assert.ok(chat.length > 0);
	assert.ok(
		chat.every(
			(model) => model.type === undefined || model.type === 'chat',
		),
	);
	assert.equal(
		models.get_model('anthropic', chat[0].id)?.id,
		chat[0].id,
	);
	assert.equal(
		models.get_model('anthropic', 'no-such-model'),
		undefined,
	);
	assert.equal(
		models.get_models().length,
		models
			.get_providers()
			.reduce(
				(total, provider) =>
					total + models.get_models(provider.id).length,
				0,
			),
	);
});

void test('classifier models come from the catalog, not from the provider list', () => {
	const models = builtin_models();

	assert.deepEqual(models.get_models('typesafe'), []);
	assert.deepEqual(
		models
			.get_models_of_type('classifier', 'typesafe')
			.map((model) => model.id),
		['jev-latest'],
	);
	assert.equal(
		models.get_model_of_type('classifier', 'typesafe', 'jev-latest')
			?.id,
		'jev-latest',
	);
	assert.equal(
		models.get_model_of_type('chat', 'typesafe', 'jev-latest'),
		undefined,
	);

	const all = models.get_models_of_type('all', 'openai');

	assert.ok(
		all.some(
			(model) => model.type === undefined || model.type === 'chat',
		),
	);
	assert.ok(all.some((model) => model.type === 'classifier'));
	assert.equal(
		models.get_models_of_type('chat', 'openai').length,
		models.get_models('openai').length,
	);
});

void test('a registered provider streams its own reply and keeps catalog classifiers', async () => {
	const probe = probe_provider();
	const models = builtin_models();

	models.set_provider(probe.provider);

	const stream = models.stream_simple(probe.model, { messages: [] });
	const { events, result } = read(stream);

	assert.deepEqual(
		(await events).map((event) => event.type),
		['start', 'done'],
	);
	assert.equal((await result).stopReason, 'stop');
	assert.deepEqual(probe.seen, [{}]);
	assert.deepEqual(
		models
			.get_models_of_type('classifier', 'typesafe')
			.map((model) => model.id),
		['jev-latest'],
	);
});

void test('a registered provider with no credential need not have one', async () => {
	const probe = probe_provider({
		provider: { id: 'keyless', auth: {}, name: 'Keyless' },
		model: { provider: 'keyless' },
	});

	const models = builtin_models();

	models.set_provider(probe.provider);

	assert.equal(
		(
			await models
				.stream_simple(probe.model, { messages: [] })
				.result()
		).stopReason,
		'stop',
	);
	assert.deepEqual(probe.seen, [{}]);
	assert.equal(await models.check_auth('keyless'), undefined);
});

void test('a stored API key is authorized before a registered provider streams', async () => {
	const store = await seeded_store('probe', {
		type: 'api_key',
		key: 'sk-stored',
	});

	const probe = probe_provider({
		provider: { auth: { apiKey: { name: 'Probe key' } } },
	});

	const models = new Models({ credentials: store });

	models.set_provider(probe.provider);
	await models.stream_simple(probe.model, { messages: [] }).result();

	assert.equal(probe.seen[0]?.apiKey, 'sk-stored');
	assert.deepEqual(await models.check_auth('probe'), {
		source: 'stored credential',
		type: 'api_key',
	});
});

void test("a registered provider's own OAuth refresh and toAuth run before streaming", async () => {
	const store = await seeded_store('probe', {
		type: 'oauth',
		refresh: 'old',
		access: 'expired',
		expires: 0,
	});

	const probe = probe_provider({
		provider: {
			auth: {
				oauth: {
					name: 'Probe sign-in',
					async refresh(current: OAuthCredential) {
						return {
							...current,
							refresh: 'new',
							access: 'valid',
							expires: Date.now() + 3_600_000,
						};
					},
					toAuth(credential: OAuthCredential) {
						return {
							apiKey: String(credential.access),
							headers: { 'x-probe': 'subscription' },
						};
					},
				},
			},
		},
	});

	const models = new Models({ credentials: store });

	models.set_provider(probe.provider);
	await models.stream_simple(probe.model, { messages: [] }).result();

	assert.equal(probe.seen[0]?.apiKey, 'valid');
	assert.equal(probe.seen[0]?.headers?.['x-probe'], 'subscription');

	const stored = await store.read('probe');

	assert.equal(stored?.type, 'oauth');
	assert.equal(
		stored?.type === 'oauth' ? stored.refresh : undefined,
		'new',
	);
});

void test('an OAuth base URL override reaches the stream model and the classifier', async () => {
	const store = await seeded_store('probe', {
		type: 'oauth',
		refresh: 'r',
		access: 'valid',
		expires: Date.now() + 3_600_000,
	});

	const seen_models: Model[] = [];
	const seen_classify: SimpleStreamOptions[] = [];

	const classifier: ClassifierModel = {
		type: 'classifier',
		id: 'probe-classifier',
		name: 'Probe classifier',
		api: 'probe',
		provider: 'probe',
		baseUrl: 'https://example.invalid/classify',
		input: ['text'],
		cost: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
		contextWindow: 1000,
	};

	const provider: Provider = {
		id: 'probe',
		name: 'Probe',
		auth: {
			oauth: {
				name: 'Probe sign-in',
				toAuth(credential: OAuthCredential) {
					return {
						apiKey: String(credential.access),
						baseUrl: 'https://proxy.example.invalid/v1',
						headers: { 'x-probe': 'subscription' },
					};
				},
			},
		},
		getModels: () => [],
		streamSimple(model) {
			seen_models.push(model);

			const reply = probe_reply(model, 'ok');

			return {
				async *[Symbol.asyncIterator]() {
					yield {
						type: 'done' as const,
						reason: 'stop' as const,
						message: reply,
					};
				},
				result: async () => reply,
			};
		},
		async classify(model, _context, options = {}) {
			seen_classify.push(options);

			return {
				api: model.api,
				provider: model.provider,
				model: model.id,
				answers: {},
				stopReason: 'stop',
				timestamp: Date.now(),
			};
		},
	};

	const models = new Models({ credentials: store });

	models.set_provider(provider);

	const model = probe_model();
	await models.stream_simple(model, { messages: [] }).result();
	await models.classify(classifier, { state: {}, questions: {} });

	assert.equal(
		seen_models[0]?.baseUrl,
		'https://proxy.example.invalid/v1',
	);
	assert.equal(seen_classify[0]?.apiKey, 'valid');
	assert.equal(
		seen_classify[0]?.headers?.['x-probe'],
		'subscription',
	);
	assert.equal(
		model.baseUrl,
		'https://example.invalid',
		'the caller model is not mutated',
	);
});

void test('an API key from the environment reaches classify with the catalog model', async () => {
	const probes: ClassifierModel[] = [];
	const seen: SimpleStreamOptions[] = [];

	const classify = async (
		model: ClassifierModel,
		_context: ClassifierContext,
		options: SimpleStreamOptions = {},
	) => {
		probes.push(model);
		seen.push(options);

		return {
			api: model.api,
			provider: model.provider,
			model: model.id,
			answers: {
				help: { type: 'bool' as const, probability: 1 },
			},
			stopReason: 'stop' as const,
			timestamp: Date.now(),
		};
	};

	const env: NonNullable<ModelsOptions['env']> = (name) =>
		name === 'TYPESAFE_API_KEY' ? 'test-secret' : undefined;

	const models = builtin_models({ env });
	const provider = models.get_provider('typesafe')!;

	const model = models.get_model_of_type(
		'classifier',
		'typesafe',
		'jev-latest',
	)!;

	models.set_provider({ ...provider, classify });

	const result = await models.classify(
		model,
		{ state: { subject: 'hi' }, questions: {} },
		{ maxRetries: 1 },
	);

	assert.equal(result.stopReason, 'stop');
	assert.equal(result.answers.help?.type, 'bool');
	assert.equal(probes[0]?.id, 'jev-latest');
	assert.equal(seen[0]?.apiKey, 'test-secret');
	assert.equal(seen[0]?.maxRetries, 1);
});

void test('classification without a credential returns a result with an error, not a throw', async () => {
	const models = builtin_models({ env: () => undefined });

	const model = models.get_model_of_type(
		'classifier',
		'typesafe',
		'jev-latest',
	)!;

	const result = await models.classify(model, {
		state: {},
		questions: {},
	});

	assert.equal(result.stopReason, 'error');
	assert.deepEqual(result.answers, {});
	assert.match(
		result.errorMessage ?? '',
		/No credentials for TypeSafe/,
	);
	assert.equal(result.model, 'jev-latest');
});

void test('a model of an unknown provider fails by name instead of routing elsewhere', async () => {
	const models = builtin_models();
	const ghost = probe_model({ provider: 'not-registered' });

	const result = await models
		.stream_simple(ghost, { messages: [] })
		.result();

	assert.equal(result.stopReason, 'error');
	assert.match(
		result.errorMessage ?? '',
		/Unknown provider: not-registered/,
	);
});

void test('a model whose api has no adapter fails by name', async () => {
	const models = builtin_models({ env: () => 'key' });

	const model = probe_model({
		provider: 'anthropic',
		api: 'no-such-api',
		baseUrl: 'https://example.invalid',
	});

	const result = await models
		.stream_simple(model, { messages: [] })
		.result();

	assert.equal(result.stopReason, 'error');
	assert.match(
		result.errorMessage ?? '',
		/no stream implementation for api "no-such-api"/,
	);
});

void test('an already aborted request ends as aborted without reaching the provider', async () => {
	const probe = probe_provider();
	const models = builtin_models();
	const stop = new AbortController();

	stop.abort();
	models.set_provider(probe.provider);

	const result = await models
		.stream_simple(
			probe.model,
			{ messages: [] },
			{ signal: stop.signal },
		)
		.result();

	assert.equal(result.stopReason, 'aborted');
	assert.equal(result.errorMessage, 'Request was aborted');
	assert.deepEqual(probe.seen, []);
});

void test('login stores an API key, check_auth reads it, and logout removes it', async () => {
	const store = new InMemoryCredentialStore();

	const env: NonNullable<ModelsOptions['env']> = (name) =>
		name === 'OPENAI_API_KEY' ? 'sk-env' : undefined;

	const models = new Models({ credentials: store, env });

	await models.login('openai', 'api_key', typing('sk-typed'));
	assert.deepEqual(await store.list(), [
		{ providerId: 'openai', type: 'api_key' },
	]);
	assert.deepEqual(await models.check_auth('openai'), {
		source: 'stored credential',
		type: 'api_key',
	});

	await models.logout('openai');
	assert.deepEqual(await store.list(), []);
	assert.deepEqual(await models.check_auth('openai'), {
		source: 'OPENAI_API_KEY',
		type: 'api_key',
	});
});

void test('login passes device and agent options through to a registered OAuth flow', async () => {
	const seen: { agentName?: string; get_device_id?: () => string }[] =
		[];

	const provider: Provider = {
		id: 'probe',
		name: 'Probe',
		auth: {
			oauth: {
				name: 'Probe sign-in',
				async login(_interaction, options) {
					seen.push(options ?? {});

					return {
						type: 'oauth',
						refresh: 'r',
						access: 'a',
						expires: Date.now() + 3_600_000,
					};
				},
				toAuth: () => ({ apiKey: 'a' }),
			},
		},
		getModels: () => [],
	};

	const store = new InMemoryCredentialStore();
	const models = new Models({ credentials: store });

	models.set_provider(provider);
	await models.login('probe', 'oauth', typing(), {
		agentName: 'svarness',
		get_device_id: () => 'device-1',
	});

	assert.equal(seen[0]?.agentName, 'svarness');
	assert.equal(seen[0]?.get_device_id?.(), 'device-1');
	assert.equal((await store.read('probe'))?.type, 'oauth');
});

void test('set_provider replaces a catalog provider in place and drops cached auth', async () => {
	const models = builtin_models({ env: () => undefined });

	const before = models
		.get_providers()
		.map((provider) => provider.id);

	const openai = models.get_provider('openai')!;
	const replaced: Provider = { ...openai, name: 'OpenAI (replaced)' };

	models.set_provider(replaced);

	assert.equal(
		models.get_provider('openai')?.name,
		'OpenAI (replaced)',
	);
	assert.deepEqual(
		models.get_providers().map((provider) => provider.id),
		before,
	);
	assert.equal(
		await models.check_auth('openai'),
		undefined,
		'an API key provider with no key and no environment key',
	);
});
