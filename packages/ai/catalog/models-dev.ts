import * as v from 'valibot';
import type { Model } from '../src/types.ts';

export const source = 'https://models.dev/experimental/v2.0/api.json';

// Match provider deployments, never a model's canonical_id across providers.
const aliases = new Map([
	['ant-ling', 'bailing'],
	['fireworks', 'fireworks-ai'],
	['kimi-coding', 'kimi-code-plan-cn'],
	['qwen-token-plan', 'alibaba-token-plan'],
	['qwen-token-plan-cn', 'alibaba-token-plan-cn'],
	['qwen-token-plan-individual', 'alibaba-token-plan'],
	['qwen-token-plan-individual-cn', 'alibaba-token-plan-cn'],
	['vercel-ai-gateway', 'vercel'],
	['zai', 'zai-coding-plan'],
	['zai-coding-cn', 'zhipuai-coding-plan'],
]);

export function upstream_id(provider: string) {
	return aliases.get(provider) ?? provider;
}

const text = v.pipe(v.string(), v.nonEmpty());
const price = v.pipe(v.number(), v.finite(), v.minValue(0));
const limit = v.pipe(v.number(), v.safeInteger(), v.minValue(0));

const rate = v.object({
	price: v.optional(price),
	unit: v.optional(text),
	overrides: v.optional(v.array(v.unknown())),
	cache: v.optional(
		v.object({
			read: v.optional(price),
			write: v.optional(v.union([price, v.record(text, price)])),
		}),
	),
});

const chat = v.object({
	name: text,
	status: v.optional(text),
	limit: v.object({ context: limit, output: limit }),
	modalities: v.object({
		input: v.array(text),
		output: v.array(text),
	}),
	capabilities: v.object({
		tools: v.object({ supported: v.boolean() }),
		reasoning: v.object({
			supported: v.boolean(),
			effort: v.optional(v.array(text)),
			toggle: v.optional(v.boolean()),
		}),
	}),
	cost: v.optional(
		v.object({
			text: v.optional(
				v.object({
					input: v.optional(rate),
					output: v.optional(rate),
				}),
			),
		}),
	),
	api: v.record(text, v.object({ base_url: text })),
});

const identity = v.object({ id: text, type: text });

const provider = v.object({
	id: text,
	models: v.record(text, v.unknown()),
});

function facts(id: string, model: v.InferOutput<typeof chat>) {
	const rates = model.cost?.text;
	const cache = rates?.input?.cache;
	const write = cache?.write;
	const inputs = model.modalities.input;
	const input: Model['input'] = [];

	if (inputs.includes('text')) input.push('text');

	if (
		inputs.some(
			(item) => item === 'image' || item.startsWith('image/'),
		)
	)
		input.push('image');

	return {
		id,
		name: model.name,
		contextWindow: model.limit.context,
		maxTokens: model.limit.output,
		cost: {
			input: rates?.input?.price,
			output: rates?.output?.price,
			cacheRead: cache?.read,
			cacheWrite: v.is(price, write) ? write : write?.['5m'],
		},
		complexPricing: Boolean(
			rates?.input?.overrides?.length ||
			rates?.output?.overrides?.length ||
			rates?.input?.unit ||
			rates?.output?.unit ||
			(write !== undefined &&
				!v.is(price, write) &&
				write['5m'] === undefined),
		),
		input,
		textOutput: model.modalities.output.includes('text'),
		tools: model.capabilities.tools.supported,
		reasoning: model.capabilities.reasoning.supported,
		effort: model.capabilities.reasoning.effort,
		toggle: model.capabilities.reasoning.toggle,
		status: model.status,
		api: model.api,
	};
}

export type Facts = ReturnType<typeof facts>;

export type Feed = Map<string, Map<string, Facts>>;

export function parse_feed(json: string, providers: string[]): Feed {
	const raw = v.parse(v.record(text, v.unknown()), JSON.parse(json));
	const result: Feed = new Map();

	for (const key of new Set(providers.map(upstream_id))) {
		if (!Object.hasOwn(raw, key)) continue;
		const entry = v.parse(provider, raw[key]);

		if (key !== entry.id)
			throw new Error(`Mismatched provider: ${key}`);
		const models = new Map<string, Facts>();

		for (const [id, record] of Object.entries(entry.models)) {
			const item = v.parse(identity, record);

			if (item.id !== id)
				throw new Error(`Mismatched model: ${key}/${id}`);

			if (item.type !== 'chat') continue;
			const parsed = v.safeParse(chat, record);

			if (!parsed.success)
				throw new Error(
					`Invalid chat metadata for ${key}/${id}: ${parsed.issues[0].message}`,
				);
			models.set(id, facts(id, parsed.output));
		}

		if (models.size) result.set(key, models);
	}

	if (!result.size)
		throw new Error('No matching chat providers in models.dev feed');

	return result;
}
