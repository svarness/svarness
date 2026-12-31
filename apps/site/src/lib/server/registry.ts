import { match_registry_spec } from '@svarness/domain';
import * as v from 'valibot';
import type { Listing } from '../extensions.ts';

const registry = 'https://registry.npmjs.org';
const keyword = 'svarness-extension';

const results = v.object({
	total: v.number(),
	objects: v.array(
		v.object({
			package: v.object({
				name: v.string(),
				publisher: v.nullish(
					v.object({ username: v.nullish(v.string()) }),
				),
			}),
			downloads: v.nullish(v.object({ monthly: v.number() })),
		}),
	),
});

const preview = v.fallback(
	v.optional(v.pipe(v.string(), v.url(), v.startsWith('https://'))),
	undefined,
);

const manifest = v.object({
	name: v.string(),
	keywords: v.array(v.string()),
	description: v.fallback(v.string(), ''),
	svarness: v.object({
		extensions: v.pipe(v.array(v.string()), v.minLength(1)),
		displayName: v.fallback(
			v.optional(v.pipe(v.string(), v.trim())),
			undefined,
		),
		image: preview,
		video: preview,
	}),
});

async function listing({
	package: pkg,
	downloads,
}: v.InferOutput<typeof results>['objects'][number]): Promise<
	Listing | undefined
> {
	const { name, publisher } = pkg;

	if (match_registry_spec(`npm:${name}`)?.name !== name) return;

	const response = await fetch(
		`${registry}/${encodeURIComponent(name)}/latest`,
	);

	if (response.status === 404) return;

	if (!response.ok)
		throw new Error(`npm: ${name} (${response.status})`);
	const parsed = v.safeParse(manifest, await response.json());

	if (
		!parsed.success ||
		parsed.output.name !== name ||
		!parsed.output.keywords.includes(keyword)
	)
		return;

	const {
		description,
		svarness: { displayName, image, video },
	} = parsed.output;

	return {
		name,
		publisher: publisher?.username ?? undefined,
		description,
		displayName,
		image,
		video,
		monthly: downloads?.monthly,
	};
}

export async function discover_extensions() {
	const listings = new Map<string, Listing>();
	let from = 0;

	while (true) {
		const response = await fetch(
			`${registry}/-/v1/search?text=keywords:${keyword}&size=250&from=${from}`,
		);

		if (!response.ok)
			throw new Error(`npm search (${response.status})`);

		const { objects, total } = v.parse(
			results,
			await response.json(),
		);

		if (!objects.length && from < total)
			throw new Error('Incomplete npm search');

		for (const item of await Promise.all(objects.map(listing))) {
			if (item) listings.set(item.name, item);
		}

		from += objects.length;

		if (from >= total) return [...listings.values()];
	}
}
