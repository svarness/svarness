import * as v from 'valibot';
import { site } from '../site.ts';
import { inventory_summary } from './inventory-report.ts';

const releases = v.array(
	v.object({
		draft: v.boolean(),
		assets: v.array(
			v.object({
				name: v.string(),
				browser_download_url: v.string(),
				digest: v.nullish(v.string()),
			}),
		),
	}),
);

export type Inventory = ReturnType<typeof inventory_summary> & {
	url: string;
	digest: string;
};

async function download(file: string, url: string, digest: string) {
	if (!url.startsWith(`${site.repository}/releases/download/`))
		throw new Error(`Unexpected inventory URL: ${url}`);
	const response = await fetch(url);

	if (!response.ok) throw new Error(`${file}: ${response.status}`);
	const bytes = await response.arrayBuffer();
	const hash = await crypto.subtle.digest('SHA-256', bytes);

	if (`sha256:${new Uint8Array(hash).toHex()}` !== digest)
		throw new Error(`GitHub asset digest mismatch: ${file}`);
	const summary = inventory_summary(new TextDecoder().decode(bytes));

	if (summary.file !== file)
		throw new Error(`Inventory filename mismatch: ${file}`);

	return { ...summary, url, digest };
}

export async function discover_inventories(
	previous: Inventory[] = [],
) {
	const cache = new Map(
		previous.map((report) => [report.url, report]),
	);

	const reports = new Map<string, Inventory>();
	const repository = new URL(site.repository).pathname;

	for (let page = 1; ; page++) {
		const response = await fetch(
			`https://api.github.com/repos${repository}/releases?per_page=100&page=${page}`,
			{ headers: { 'User-Agent': 'svarness.com' } },
		);

		if (!response.ok)
			throw new Error(`GitHub releases: ${response.status}`);
		const batch = v.parse(releases, await response.json());

		for (const release of batch) {
			if (release.draft) continue;

			const assets = release.assets.filter((asset) =>
				asset.name.endsWith('.cdx.json'),
			);

			const entries = await Promise.all(
				assets.map(
					async ({ name, browser_download_url: url, digest }) => {
						if (!digest)
							throw new Error(`Missing asset digest: ${name}`);
						const saved = cache.get(url);

						return saved?.digest === digest
							? saved
							: download(name, url, digest);
					},
				),
			);

			for (const report of entries) {
				if (reports.has(report.file))
					throw new Error(`Duplicate inventory: ${report.file}`);
				reports.set(report.file, report);
			}
		}

		if (!response.headers.get('link')?.includes('rel="next"')) break;
	}

	return [...reports.values()].sort(
		(a, b) =>
			Number(a.name.startsWith('@')) -
				Number(b.name.startsWith('@')) ||
			a.name.localeCompare(b.name) ||
			b.version.localeCompare(a.version, 'en', { numeric: true }),
	);
}
