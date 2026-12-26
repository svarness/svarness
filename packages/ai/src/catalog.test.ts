import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog_data } from './catalog-data.ts';
import { catalog } from './catalog.ts';
import { is_boolean, is_number, is_string } from './wire-values.ts';

// The counts below pin the generated snapshot. Regenerating the data changes
// them on purpose: the diff is the review.
const provider_count = 43;
const chat_model_count = 1689;
const classifier_model_count = 104;

const chat_apis = [
	'anthropic-messages',
	'azure-openai-responses',
	'bedrock-converse-stream',
	'google-generative-ai',
	'google-vertex',
	'mistral-conversations',
	'openai-codex-responses',
	'openai-completions',
	'openai-responses',
	'pi-messages',
];

const classifier_apis = [
	'cloudflare-workers-ai-system-one',
	'openai-decisions',
	'pi-decision',
	'typesafe-system-one',
];

void test('catalog returns every provider once, in data order', () => {
	const entries = catalog();
	assert.deepEqual(
		entries.map((entry) => entry.provider.id),
		catalog_data.map((entry) => entry.provider.id),
	);
	assert.equal(entries.length, provider_count);
	assert.equal(
		new Set(entries.map((entry) => entry.provider.id)).size,
		entries.length,
	);
});

void test('catalog carries the generated snapshot', () => {
	const entries = catalog();

	const chat = entries.reduce(
		(count, entry) => count + entry.provider.getModels().length,
		0,
	);

	const classifiers = entries.reduce(
		(count, entry) => count + entry.classifiers.length,
		0,
	);

	assert.equal(chat, chat_model_count);
	assert.equal(classifiers, classifier_model_count);
	assert.equal(
		entries.reduce(
			(count, entry) => count + entry.env_keys.length,
			0,
		),
		47,
	);
});

void test('chat models are complete and internally consistent', () => {
	const apis = new Set<string>();

	for (const entry of catalog()) {
		const { provider } = entry;
		assert.ok(provider.id.length > 0);
		assert.ok(provider.name.length > 0);
		assert.ok(
			provider.auth.apiKey || provider.auth.oauth,
			`${provider.id} has no auth method`,
		);
		const ids = new Set<string>();

		for (const model of entry.provider.getModels()) {
			const where = `${provider.id}/${model.id}`;
			assert.ok(model.id.length > 0, `${where} has no id`);
			assert.ok(!ids.has(model.id), `${where} is listed twice`);
			ids.add(model.id);
			assert.ok(model.name.length > 0, `${where} has no name`);
			assert.equal(
				model.provider,
				provider.id,
				`${where} claims another provider`,
			);
			assert.equal(
				model.type === undefined || model.type === 'chat',
				true,
				`${where} has type ${model.type}`,
			);
			assert.ok(
				model.input.length > 0,
				`${where} has no input modality`,
			);

			for (const input of model.input)
				assert.ok(
					input === 'text' || input === 'image',
					`${where} input ${input}`,
				);

			for (const rate of [
				model.cost.input,
				model.cost.output,
				model.cost.cacheRead,
				model.cost.cacheWrite,
			]) {
				assert.equal(
					is_number(rate),
					true,
					`${where} has a non-numeric price`,
				);
				assert.ok(
					Number.isFinite(rate) && rate >= 0,
					`${where} has price ${rate}`,
				);
			}

			for (const tier of model.cost.tiers ?? []) {
				assert.ok(
					Number.isFinite(tier.inputTokensAbove) &&
						tier.inputTokensAbove > 0,
					`${where} has a bad tier`,
				);
				assert.ok(Number.isFinite(tier.input), `${where} tier price`);
			}

			assert.ok(
				Number.isInteger(model.contextWindow) &&
					model.contextWindow > 0,
				`${where} context window`,
			);
			assert.ok(
				Number.isInteger(model.maxTokens) && model.maxTokens > 0,
				`${where} max tokens`,
			);
			assert.equal(
				is_boolean(model.reasoning),
				true,
				`${where} reasoning`,
			);
			assert.ok(
				/^https?:\/\//.test(model.baseUrl) || model.baseUrl === '',
				`${where} baseUrl ${model.baseUrl}`,
			);

			if (model.thinkingLevelMap) {
				for (const value of Object.values(model.thinkingLevelMap)) {
					assert.ok(
						value === null || is_string(value),
						`${where} thinking level map`,
					);
				}
			}

			apis.add(model.api);
		}
	}

	// Every chat api here has a chat adapter in this package. A new api id is a
	// new adapter, not a catalog-only change.
	assert.deepEqual([...apis].sort(), chat_apis);
});

void test('classifier models are classifiers, never chat models', () => {
	const apis = new Set<string>();

	for (const entry of catalog()) {
		const classifier_ids = new Set<string>();

		for (const model of entry.classifiers) {
			const where = `${entry.provider.id}/${model.id}`;
			assert.equal(model.type, 'classifier', where);
			assert.equal(
				model.provider,
				entry.provider.id,
				`${where} claims another provider`,
			);
			// An id may exist for both operations on purpose (openai/gpt-6-luna does),
			// so uniqueness holds within each type, not across them.
			assert.ok(
				!classifier_ids.has(model.id),
				`${where} is listed twice`,
			);
			classifier_ids.add(model.id);
			assert.ok(
				Number.isInteger(model.contextWindow) &&
					model.contextWindow > 0,
				`${where} context window`,
			);
			assert.ok(
				Number.isFinite(model.cost.input) && model.cost.input >= 0,
				`${where} price`,
			);
			assert.ok(
				/^https?:\/\//.test(model.baseUrl),
				`${where} baseUrl ${model.baseUrl}`,
			);
			apis.add(model.api);
		}
	}

	assert.deepEqual([...apis].sort(), classifier_apis);
});

void test('env keys are unique environment names in resolution order', () => {
	const by_id = new Map(
		catalog().map((entry) => [entry.provider.id, entry.env_keys]),
	);

	for (const [id, env_keys] of by_id) {
		assert.equal(
			new Set(env_keys).size,
			env_keys.length,
			`${id} repeats an env name`,
		);

		for (const name of env_keys)
			assert.match(name, /^[A-Z][A-Z0-9_]*$/, `${id} env ${name}`);
	}

	// Order is the provider's own resolution order: an auth token, then the
	// OAuth token, then the API key.
	assert.deepEqual(by_id.get('anthropic'), [
		'ANTHROPIC_AUTH_TOKEN',
		'ANTHROPIC_OAUTH_TOKEN',
		'ANTHROPIC_API_KEY',
	]);
	assert.deepEqual(by_id.get('openai'), ['OPENAI_API_KEY']);
	// OAuth-only provider, and Bedrock's ambient AWS credentials, read no key env var.
	assert.deepEqual(by_id.get('openai-codex'), []);
	assert.deepEqual(by_id.get('amazon-bedrock'), []);
});

void test('each call returns copies a caller cannot leak into the catalog', () => {
	const first = catalog();

	const entry = first.find(
		(candidate) => candidate.provider.id === 'openrouter',
	);

	assert.ok(entry);
	const model = entry.provider.getModels()[0];
	assert.ok(model);

	const original_price = model.cost.input;
	const original_inputs = model.input.length;
	model.cost.input = 999;
	model.input.push('image');
	entry.env_keys.push('LEAKED_KEY');

	if (model.compat) model.compat.supportsStrictMode = 'leaked';

	const second = catalog();

	const again = second.find(
		(candidate) => candidate.provider.id === 'openrouter',
	);

	assert.ok(again);
	assert.equal(
		again.provider.getModels()[0].cost.input,
		original_price,
	);
	assert.equal(
		again.provider.getModels()[0].input.length,
		original_inputs,
	);
	assert.deepEqual(again.env_keys, ['OPENROUTER_API_KEY']);
	assert.equal(
		again.provider.getModels().length,
		entry.provider.getModels().length,
	);

	const again_model = again.provider.getModels()[0];

	const again_compat = again_model.compat;

	if (again_compat)
		assert.notEqual(again_compat.supportsStrictMode, 'leaked');

	// getModels hands out a fresh list per call, so a caller that sorts or
	// truncates its own list cannot reorder the provider for anyone else.
	const provider = catalog()[0].provider;
	const list = provider.getModels();
	assert.notEqual(provider.getModels(), list);
	assert.equal(provider.getModels().length, list.length);
});

void test('gateway-only facts stay in the data instead of vanishing', () => {
	const entries = catalog();

	const data_by_id = new Map(
		catalog_data.map((entry) => [entry.provider.id, entry]),
	);

	let routed = 0;

	for (const entry of entries) {
		const data = data_by_id.get(entry.provider.id);
		assert.ok(data);

		const data_models = new Map(
			data.provider.models.map((model) => [model.id, model]),
		);

		for (const model of entry.provider.getModels()) {
			const source = data_models.get(model.id);
			assert.ok(
				source,
				`${entry.provider.id}/${model.id} missing from catalog-data`,
			);

			// lab/enabled/free/providers have no field in our Model contract, so they
			// are read from catalog-data only. Losing them there would be a silent gap.
			if (source.lab === undefined) continue;
			routed += 1;
			assert.equal(is_string(source.lab), true);
			assert.equal(is_boolean(source.enabled), true);
			assert.ok(source.providers && source.providers.length > 0);

			for (const route of source.providers) {
				assert.ok(route.id.length > 0 && route.name.length > 0);
				assert.ok(
					route.credential.length > 0 && route.source.length > 0,
				);
			}

			assert.equal('lab' in model, false);
		}
	}

	assert.equal(routed, 36);
});
