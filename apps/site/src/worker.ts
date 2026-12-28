import {
	discover_inventories,
	type Inventory,
} from './lib/server/inventories.ts';
import { discover_extensions } from './lib/server/registry.ts';
import { site } from './lib/site.ts';

type Bindings = {
	EXTENSIONS: {
		get(key: string): Promise<string | null>;
		put(key: string, value: string): Promise<void>;
	};
	ASSETS: { fetch(request: Request): Promise<Response> };
};

const catalogue = 'catalogue';
const inventories = 'inventories';
const inventory_path = '/api/inventories';

async function snapshot(
	{ EXTENSIONS, ASSETS }: Bindings,
	key: string,
	request: Request,
) {
	const cached = await EXTENSIONS.get(key).catch((error) => {
		console.warn(`Could not read ${key} from KV:`, error);

		return null;
	});

	if (cached)
		return new Response(cached, {
			headers: {
				'Content-Type': 'application/json',
				'Cache-Control': 'public, max-age=300',
			},
		});

	const asset = await ASSETS.fetch(request);
	const response = new Response(asset.body, asset);
	response.headers.set('Content-Type', 'application/json');

	return response;
}

async function reports(env: Bindings) {
	const response = await snapshot(
		env,
		inventories,
		new Request(site.url + inventory_path),
	);

	const data: Inventory[] = await response.json();

	return data;
}

export default {
	async scheduled({ cron }: { cron: string }, env: Bindings) {
		if (cron === '30 * * * *') {
			const updated = await discover_inventories(await reports(env));
			await env.EXTENSIONS.put(inventories, JSON.stringify(updated));

			return;
		}

		const listings = await discover_extensions();
		await env.EXTENSIONS.put(catalogue, JSON.stringify(listings));
	},

	async fetch(request: Request, env: Bindings) {
		const { pathname } = new URL(request.url);

		if (pathname === '/api/extensions')
			return snapshot(env, catalogue, request);

		if (pathname === inventory_path)
			return snapshot(env, inventories, request);

		// Keep links to reports published before the move to GitHub Releases.
		const file = pathname.match(
			/^\/security\/sbom\/([^/]+\.cdx\.json)$/,
		)?.[1];

		if (file) {
			const report = (await reports(env)).find(
				(item) =>
					item.file === file ||
					encodeURIComponent(item.file) === file,
			);

			if (report) return Response.redirect(report.url, 302);
		}

		return env.ASSETS.fetch(request);
	},
};
