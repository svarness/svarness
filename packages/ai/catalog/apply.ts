import { execFileSync } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import * as v from 'valibot';
import {
	catalog_data,
	type CatalogDataEntry,
} from '../src/catalog-data.ts';
import type { Model } from '../src/types.ts';
import { effort_difference } from './effort.ts';
import {
	parse_feed,
	upstream_id,
	type Facts,
	type Feed,
} from './models-dev.ts';
import { render_catalog_data_file } from './profiles.ts';
import {
	limit_fields,
	price_fields,
	provider_ids,
	update_problem,
} from './review.ts';

const selection = v.strictObject({
	provider: v.string(),
	id: v.string(),
	template: v.optional(v.string()),
	fields: v.optional(
		v.array(
			v.picklist([
				...limit_fields,
				...price_fields.map((key) => `cost.${key}`),
			]),
		),
	),
});

const routes = new Map([
	['anthropic-messages', 'messages'],
	['openai-completions', 'chat-completions'],
	['openai-responses', 'responses'],
	['google-generative-ai', 'generate-content'],
]);

function verify_template(model: Model, next: Facts) {
	const api = routes.get(model.api);
	const endpoint = api && next.api[api]?.base_url;
	const base = model.baseUrl.replace(/\/$/, '');

	if (!endpoint || (endpoint !== base && endpoint !== `${base}/v1`))
		throw new Error(`Review the API and endpoint for ${next.id}`);

	if (
		model.reasoning !== next.reasoning ||
		!next.tools ||
		!next.textOutput ||
		!next.input.includes('text') ||
		next.status === 'deprecated'
	)
		throw new Error(`Review the capabilities of ${next.id}`);

	// The new model inherits the template's thinking levels, so they must be
	// the levels the source states for it.
	if (effort_difference(model, next))
		throw new Error(`Review the thinking levels of ${next.id}`);
}

/**
 * A new model inherits the template's cache rates where the source states
 * none. A nonzero rate is the template's own agreement, not this model's.
 */
function verify_cache_rates(model: Model, next: Facts) {
	for (const key of ['cacheRead', 'cacheWrite'] as const)
		if (next.cost[key] === undefined && model.cost[key] !== 0)
			throw new Error(`Review ${key} pricing for ${next.id}`);
}

// Import only factual fields. Transport, credentials, thinking maps and
// provider-specific behavior always come from the local catalog.
function updated(
	model: Model,
	next: Facts,
	fields?: string[],
): Model {
	const problem = update_problem(model, next);

	if (problem) throw new Error(problem);

	const result = { ...model, cost: { ...model.cost } };

	for (const key of limit_fields)
		if (!fields || fields.includes(key)) result[key] = next[key];

	for (const key of price_fields)
		if (!fields || fields.includes(`cost.${key}`))
			result.cost[key] = next.cost[key] ?? model.cost[key];

	return result;
}

export function apply_selection(
	catalog: readonly CatalogDataEntry[],
	feed: Feed,
	selected: v.InferOutput<typeof selection>[],
) {
	const result = structuredClone(catalog);

	for (const { provider, id, template, fields } of selected) {
		const models = result.find(
			(entry) => entry.provider.id === provider,
		)?.provider.models;

		const next = feed.get(upstream_id(provider))?.get(id);

		if (!models || !next)
			throw new Error(`No matching model: ${provider}/${id}`);
		const index = models.findIndex((model) => model.id === id);

		if (index !== -1) {
			models[index] = updated(models[index], next, fields);
			continue;
		}

		const base = models.find((model) => model.id === template);

		if (!base)
			throw new Error(`Choose a template in ${provider} for ${id}`);
		verify_template(base, next);
		verify_cache_rates(base, next);
		models.push({
			...updated(base, next),
			id,
			name: next.name,
			input: next.input,
		});
	}

	return result;
}

if (import.meta.main) {
	const [file, plan] = process.argv.slice(2);

	if (!file || !plan)
		throw new Error(
			'Usage: catalog:apply <models-dev.json> <selection.json>',
		);
	const feed = parse_feed(await readFile(file, 'utf8'), provider_ids);

	const selected = v.parse(
		v.array(selection),
		JSON.parse(await readFile(plan, 'utf8')),
	);

	const result = apply_selection(catalog_data, feed, selected);

	const target = fileURLToPath(
		new URL('../src/catalog-data.ts', import.meta.url),
	);

	const current = await readFile(target, 'utf8');

	// The renderer throws unless resolving the generated profiles gives the
	// catalog back byte for byte, so a lossy generation never reaches disk.
	const formatted = execFileSync(
		'vp',
		['fmt', '--stdin-filepath', target],
		{
			input: render_catalog_data_file(current, result),
			encoding: 'utf8',
			maxBuffer: 8 * 1024 * 1024,
		},
	);

	if (formatted !== current) {
		const temporary = `${target}.${process.pid}.tmp`;
		await writeFile(temporary, formatted);
		await rename(temporary, target);
	}

	console.log(
		`${selected.length} selections; ${result.reduce((count, entry) => count + entry.provider.models.length, 0)} chat models. Review the diff and catalog.test.ts snapshot.`,
	);
}
