import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { catalog_data } from '../src/catalog-data.ts';
import { get_supported_thinking_levels } from '../src/helpers.ts';
import type { Model } from '../src/types.ts';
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

type Value = string | number | boolean | string[];

function differences(model: Model, next: Facts) {
	const changed: { field: string; before: Value; after: Value }[] =
		[];

	const compare = (
		field: string,
		before: Value,
		after: Value | undefined,
	) => {
		if (after !== undefined && !isDeepStrictEqual(before, after))
			changed.push({ field, before, after });
	};

	for (const field of [
		'contextWindow',
		'maxTokens',
		'input',
		'reasoning',
	] as const)
		compare(field, model[field], next[field]);

	for (const key of [
		'input',
		'output',
		'cacheRead',
		'cacheWrite',
	] as const)
		compare(`cost.${key}`, model.cost[key], next.cost[key]);

	if (next.effort) {
		const efforts = get_supported_thinking_levels(model).flatMap(
			(level) =>
				level === 'off'
					? []
					: [model.thinkingLevelMap?.[level] ?? level],
		);

		compare(
			'effort',
			[...new Set(efforts)].sort(),
			[...next.effort].sort(),
		);
	}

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

				if (fields.length) changed.push({ id: model.id, fields });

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

function summary(rows: ReturnType<typeof review>, digest: string) {
	const lines = [
		'# models.dev chat catalog review',
		'',
		`[Source](${source}) · SHA-256: \`${digest}\``,
		'',
		'No catalog writes. New IDs are candidates, not verified integrations. Missing IDs are not removals. See report.json for field changes and pricing, status or tool support flags.',
		'',
		'| Provider | Matched / bundled | New | Changed | Flagged | Missing |',
		'| --- | ---: | ---: | ---: | ---: | ---: |',
	];

	for (const row of rows) {
		const counts = row.covered
			? `${row.matched} / ${row.total}`
			: `unmapped / ${row.total}`;

		lines.push(
			`| ${row.id} | ${counts} | ${row.added.length} | ${row.changed.length} | ${row.flagged.length} | ${row.missing.length} |`,
		);
	}

	return lines.join('\n') + '\n';
}

async function download() {
	const response = await fetch(source);

	if (!response.ok)
		throw new Error(`models.dev HTTP ${response.status}`);

	return response.text();
}

if (import.meta.main) {
	const [directory, file] = process.argv.slice(2);

	if (!directory)
		throw new Error(
			'Usage: catalog:review <directory> [models-dev.json]',
		);
	const json = file ? await readFile(file, 'utf8') : await download();
	const sha256 = createHash('sha256').update(json).digest('hex');
	const rows = review(parse_feed(json, provider_ids), providers);
	const markdown = summary(rows, sha256);
	await mkdir(directory, { recursive: true });
	await writeFile(join(directory, 'models-dev.json'), json);
	await writeFile(
		join(directory, 'report.json'),
		JSON.stringify({ source, sha256, providers: rows }, null, 2) +
			'\n',
	);
	await writeFile(join(directory, 'summary.md'), markdown);
	console.log(markdown);
}
