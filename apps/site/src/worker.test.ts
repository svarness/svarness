import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import worker from './worker.ts';

function bindings() {
	const store = new Map<string, string>();

	return {
		EXTENSIONS: {
			async get(key: string) {
				return store.get(key) ?? null;
			},
			async put(key: string, value: string) {
				store.set(key, value);
			},
		},
		ASSETS: {
			fetch: async (request: Request) =>
				new Response(
					JSON.stringify([
						{ name: 'built', path: new URL(request.url).pathname },
					]),
				),
		},
	};
}

const request = new Request('https://svarness.com/api/extensions');

test('the first request serves the built catalogue before the first scheduled refresh', async () => {
	const response = await worker.fetch(request, bindings());
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toBe(
		'application/json',
	);
	expect(await response.json()).toEqual([
		{ name: 'built', path: '/api/extensions' },
	]);
});

test('old SBOM links redirect to release assets even if a GitHub refresh fails', async () => {
	const env = bindings();
	const file = '@svarness-talk-0.3.0-linux-x64.cdx.json';
	const url = `https://github.com/svarness/svarness/releases/download/svarness%400.26.0/${encodeURIComponent(file)}`;
	const reports = [{ file, url, digest: 'sha256:cached' }];
	env.ASSETS.fetch = async () => Response.json(reports);

	const github = vi.fn(async () =>
		Response.json([
			{
				draft: false,
				assets: [
					{
						name: file,
						browser_download_url: url,
						digest: reports[0].digest,
					},
				],
			},
		]),
	);

	vi.stubGlobal('fetch', github);
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	const event = { cron: '30 * * * *' };
	await worker.scheduled(event, env);
	env.ASSETS.fetch = async () => new Response(null, { status: 404 });
	github.mockResolvedValue(new Response(null, { status: 503 }));
	await expect(worker.scheduled(event, env)).rejects.toThrow('503');

	const index = await worker.fetch(
		new Request('https://svarness.com/api/inventories'),
		env,
	);

	expect(await index.json()).toEqual(reports);

	for (const path of [file, encodeURIComponent(file)]) {
		const response = await worker.fetch(
			new Request(`https://svarness.com/security/sbom/${path}`),
			env,
		);

		expect(response.headers.get('location')).toBe(url);
	}

	expect(
		(
			await worker.fetch(
				new Request(
					'https://svarness.com/security/sbom/unknown.cdx.json',
				),
				env,
			)
		).status,
	).toBe(404);
});

test('the scheduled refresh follows npm pages and publishes metadata, not package code or publisher email', async () => {
	const env = bindings();
	const name = '@example/hello';
	const image = 'https://example.org/hello.png';
	const video = 'https://example.org/hello.mp4';

	const registry = vi.fn(async (url: string) => {
		const { searchParams, pathname } = new URL(url);

		if (pathname === '/-/v1/search') {
			const first = searchParams.get('from') === '0';

			return Response.json({
				total: 2,
				objects: [
					{
						package: {
							name: first ? 'not-an-extension' : name,
							publisher: {
								username: 'sam',
								email: 'private@example.org',
							},
						},
						downloads: { monthly: 21 },
					},
				],
			});
		}

		if (pathname === '/not-an-extension/latest')
			return Response.json({ name: 'not-an-extension' });

		return Response.json({
			name,
			keywords: ['svarness-extension'],
			description: 'Say hello',
			svarness: {
				extensions: ['./index.js'],
				displayName: 'Hello!',
				image,
				video,
			},
		});
	});

	vi.stubGlobal('fetch', registry);
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	const event = { cron: '0 * * * *' };
	await worker.scheduled(event, env);
	const response = await worker.fetch(request, env);
	expect(await response.json()).toEqual([
		{
			name,
			publisher: 'sam',
			monthly: 21,
			description: 'Say hello',
			displayName: 'Hello!',
			image,
			video,
		},
	]);
	registry.mockResolvedValue(new Response(null, { status: 503 }));
	await expect(worker.scheduled(event, env)).rejects.toThrow('503');
	registry.mockClear();
	expect(
		await (await worker.fetch(request, env)).json(),
	).toMatchObject([{ name }]);
	expect(registry).not.toHaveBeenCalled();
});
