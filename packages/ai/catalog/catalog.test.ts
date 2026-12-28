import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalog_data } from '../src/catalog-data.ts';
import type { JsonObject } from '../src/types.ts';
import { apply_selection } from './apply.ts';
import { compare } from './delta.ts';
import { parse_feed } from './models-dev.ts';
import { review } from './review.ts';

const provider = 'fireworks';
const source = 'fireworks-ai';
const template = 'accounts/fireworks/models/deepseek-v4p1-flash-1017';
const id = 'accounts/fireworks/models/example';

const entry = catalog_data.find(
	(item) => item.provider.id === provider,
)!;

const sibling = entry.provider.models.find(
	(model) => model.id === template,
)!;

const selection = [{ provider, id, template }];

function chat(key: string) {
	return {
		id: key,
		type: 'chat',
		name: 'Example',
		limit: { context: 128000, output: 32000 },
		modalities: {
			input: ['text', 'image/png', 'application/pdf'],
			output: ['text'],
		},
		capabilities: {
			tools: { supported: true },
			reasoning: { supported: true, effort: ['low', 'high', 'max'] },
		},
		api: {
			messages: { base_url: 'https://api.fireworks.ai/inference/v1' },
		},
		cost: {
			text: {
				input: {
					price: 1,
					cache: { read: 0, write: { '5m': 1.25, '1h': 2 } },
				},
				output: { price: 4 },
			},
		},
	};
}

function parse(models: JsonObject) {
	return parse_feed(
		JSON.stringify({ [source]: { id: source, models } }),
		[provider],
	);
}

void test('review matches provider aliases and separates missing, deprecated, changed and new chat IDs', () => {
	const feed = parse({
		[template]: { ...chat(template), status: 'deprecated' },
		[id]: chat(id),
		other: { id: 'other', type: 'embedding' },
	});

	const [row, absent] = review(feed, [
		{
			id: provider,
			models: [sibling, { ...sibling, id: 'local-only' }],
		},
		{ id: 'openai-codex', models: [sibling] },
	]);

	assert.equal(row.upstream, source);
	assert.deepEqual(
		row.added.map((model) => model.id),
		[id],
	);
	assert.deepEqual(row.missing, ['local-only']);
	assert.equal(row.flagged[0].status, 'deprecated');
	assert.equal(row.changed[0].id, template);
	assert.ok(
		row.changed[0].fields.some(
			(field) =>
				field.field === 'cost.cacheRead' && field.after === 0,
		),
	);
	assert.equal(absent.covered, false);
	assert.deepEqual(absent.missing, []);
});

void test('a reviewed addition uses local transport and fresh prices without touching other entries', () => {
	const feed = parse({
		[id]: { ...chat(id), headers: { 'x-untrusted': 'no' } },
	});

	const result = apply_selection([entry], feed, selection);
	const added = result[0].provider.models.pop()!;

	assert.deepEqual(result, [entry]);
	assert.deepEqual(added, {
		...sibling,
		id,
		name: 'Example',
		input: ['text', 'image'],
		contextWindow: 128000,
		maxTokens: 32000,
		cost: { input: 1, output: 4, cacheRead: 0, cacheWrite: 1.25 },
	});
});

void test('refreshing a selected ID preserves the local name and capabilities and is idempotent', () => {
	const feed = parse({ [template]: chat(template) });
	const plan = [{ provider, id: template }];
	const updated = apply_selection([entry], feed, plan);
	assert.deepEqual(apply_selection(updated, feed, plan), updated);

	const model = updated[0].provider.models.find(
		(m) => m.id === template,
	)!;

	assert.equal(model.name, sibling.name);
	assert.deepEqual(model.thinkingLevelMap, sibling.thinkingLevelMap);
	assert.equal(model.cost.input, 1);
	assert.equal(model.maxTokens, 32000);
});

void test('automatic proposals keep accepted fields and skip additions and unsupported pricing', () => {
	const complex = chat('complex');

	const feed = parse({
		[template]: chat(template),
		[id]: chat(id),
		complex: {
			...complex,
			cost: {
				text: {
					...complex.cost.text,
					input: { price: 1, unit: 'request' },
				},
			},
		},
	});

	const local = structuredClone(entry);
	local.provider.models = [sibling, { ...sibling, id: 'complex' }];
	const rows = review(feed, [local.provider]);
	const { items } = compare(rows);

	const rate = items.find((item) =>
		item.key.endsWith('|cost.cacheRead'),
	);

	assert.ok(rate);

	const accepted = JSON.stringify({
		accepted: [{ ...rate, reason: 'contract rate' }],
	});

	const { selection } = compare(
		rows,
		JSON.stringify({ findings: items }),
		accepted,
	);

	const result = apply_selection([local], feed, selection);

	const expected = apply_selection([local], feed, [
		{ provider, id: template },
	]);

	expected[0].provider.models[0].cost.cacheRead =
		sibling.cost.cacheRead;
	assert.deepEqual(result, expected);
	const updated = review(feed, [result[0].provider]);
	assert.deepEqual(
		compare(updated, undefined, accepted).selection,
		[],
	);
});

void test('new models cannot inherit incompatible effort levels or unstated nonzero cache prices', () => {
	const candidate = chat(id);
	const reasoning = candidate.capabilities.reasoning;
	reasoning.effort = ['low', 'medium', 'high', 'xhigh', 'max'];

	const apply = () =>
		apply_selection([entry], parse({ [id]: candidate }), selection);

	assert.throws(apply, /thinking levels/);

	reasoning.effort = ['none', 'low', 'high', 'max'];
	const rate = candidate.cost.text.input;

	const no_cache = {
		...candidate,
		cost: {
			text: { ...candidate.cost.text, input: { price: rate.price } },
		},
	};

	assert.throws(
		() =>
			apply_selection([entry], parse({ [id]: no_cache }), selection),
		/cacheRead pricing/,
	);
	assert.equal(apply()[0].provider.models.at(-1)?.cost.cacheRead, 0);
});

void test('invalid data or a mismatched route cannot create a catalog entry', () => {
	assert.throws(
		() => parse({ [id]: chat('different') }),
		/Mismatched model/,
	);
	assert.throws(
		() =>
			parse({
				[id]: { ...chat(id), limit: { context: -1, output: 5 } },
			}),
		/Invalid chat metadata/,
	);

	const feed = parse({
		[id]: {
			...chat(id),
			api: { messages: { base_url: 'https://other.invalid' } },
		},
	});

	assert.throws(
		() => apply_selection([entry], feed, selection),
		/endpoint/,
	);
});
