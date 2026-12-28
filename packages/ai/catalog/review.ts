import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { catalog_data } from '../src/catalog-data.ts';
import type { Model } from '../src/types.ts';
import { compare, render_summary } from './delta.ts';
import { effort_difference } from './effort.ts';
import {
	parse_feed,
	source,
	upstream_id,
	type Facts,
	type Feed,
} from './models-dev.ts';

export const providers = catalog_data
	.map(({ provider }) => provider)
	.filter((p) => p.models.length);

export const provider_ids = providers.map((p) => p.id);

/** A compared value: what one field held locally or upstream. */
type Value = string | number | boolean | string[];

export type ReviewRow = ReturnType<typeof review>[number];

export const limit_fields = ['contextWindow', 'maxTokens'] as const;

export const price_fields = [
	'input',
	'output',
	'cacheRead',
	'cacheWrite',
] as const;

export function update_problem(model: Model, next: Facts) {
	if (
		next.cost.input === undefined ||
		next.cost.output === undefined ||
		next.complexPricing ||
		model.cost.tiers ||
		model.cost.imageOutput !== undefined
	)
		return `Review pricing for ${next.id}`;

	if (!next.contextWindow || !next.maxTokens)
		return `Missing limits for ${next.id}`;
}

function differences(model: Model, next: Facts) {
	const changed: { field: string; before: Value; after: Value }[] =
		[];

	const compare_field = (
		field: string,
		before: Value,
		after: Value | undefined,
	) => {
		if (after !== undefined && !isDeepStrictEqual(before, after))
			changed.push({ field, before, after });
	};

	for (const field of [
		...limit_fields,
		'input',
		'reasoning',
	] as const)
		compare_field(field, model[field], next[field]);

	for (const key of price_fields)
		compare_field(`cost.${key}`, model.cost[key], next.cost[key]);

	const effort = effort_difference(model, next);

	if (effort)
		changed.push({
			field: 'effort',
			before: effort.before,
			after: effort.after,
		});

	return changed;
}

export function review(
	feed: Feed,
	local: Pick<(typeof providers)[number], 'id' | 'models'>[],
) {
	return local.map(({ id, models }) => {
		const upstream = upstream_id(id);
		const available = feed.get(upstream);
		const bundled = new Map(models.map((model) => [model.id, model]));
		const added: Facts[] = [];
		const changed = [];
		const missing = [];
		const flagged = [];
		let matched = 0;

		if (available) {
			for (const model of models) {
				const next = available.get(model.id);

				if (!next) {
					missing.push(model.id);
					continue;
				}

				matched++;
				const fields = differences(model, next);

				if (fields.length)
					changed.push({
						id: model.id,
						fields,
						applicable: !update_problem(model, next),
					});

				if (
					!next.tools ||
					!next.textOutput ||
					next.status ||
					next.complexPricing ||
					next.cost.input === undefined ||
					next.cost.output === undefined
				)
					flagged.push({
						id: model.id,
						tools: next.tools,
						textOutput: next.textOutput,
						status: next.status,
						complexPricing: next.complexPricing,
						cost: next.cost,
					});
			}

			for (const key of [...available.keys()].sort()) {
				if (!bundled.has(key)) added.push(available.get(key)!);
			}
		}

		return {
			id,
			upstream,
			covered: Boolean(available),
			total: models.length,
			matched,
			added,
			changed,
			flagged,
			missing,
		};
	});
}

async function read_previous(path?: string) {
	if (!path) return;

	try {
		return await readFile(path, 'utf8');
	} catch (error) {
		// The scheduled review starts with an empty cache.
		if (
			error instanceof Error &&
			'code' in error &&
			error.code === 'ENOENT'
		)
			return;
		throw error;
	}
}

async function download() {
	const response = await fetch(source);

	if (!response.ok)
		throw new Error(`models.dev HTTP ${response.status}`);

	return response.text();
}

if (import.meta.main) {
	const { positionals, values } = parseArgs({
		allowPositionals: true,
		options: {
			previous: { type: 'string' },
			accepted: { type: 'string' },
		},
	});

	const [directory, file] = positionals;

	if (!directory || positionals.length > 2)
		throw new Error(
			'Usage: catalog:review <directory> [models-dev.json] [--previous report.json] [--accepted file.json]',
		);

	const json = file ? await readFile(file, 'utf8') : await download();
	const sha256 = createHash('sha256').update(json).digest('hex');
	const rows = review(parse_feed(json, provider_ids), providers);

	const accepted =
		values.accepted ??
		new URL('delta-accepted.json', import.meta.url);

	const delta = compare(
		rows,
		await read_previous(values.previous),
		await readFile(accepted, 'utf8'),
	);

	const markdown = render_summary(rows, delta, sha256);

	const report = {
		source,
		sha256,
		providers: rows,
		findings: delta.items,
		resolved: delta.resolved,
		delta: {
			previous: delta.previous,
			counts: delta.counts,
			stale: delta.stale,
		},
	};

	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, 'models-dev.json'), json);
	await writeFile(
		join(directory, 'report.json'),
		JSON.stringify(report, null, 2) + '\n',
	);
	await writeFile(
		join(directory, 'selection.json'),
		JSON.stringify(delta.selection, null, 2) + '\n',
	);
	await writeFile(join(directory, 'summary.md'), markdown);
	console.log(markdown);
}
