import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vite-plus/test';
import { builtin_providers, sandbox_providers } from './index.ts';

test('built-in provider IDs use lowercase words separated by hyphens', () => {
	for (const entry of sandbox_providers)
		expect(entry.id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
});

test('only the two keyed remote providers are built in', () => {
	expect(sandbox_providers.map((entry) => entry.id)).toEqual([
		'docker-cloud',
		'daytona',
	]);

	for (const entry of sandbox_providers)
		expect(entry.key, entry.id).toBeDefined();
});

test('the lazy Daytona adapter uses the host sender only for commands and forwards cancellation', async () => {
	const remote = {
		id: 'sbx_1',
		name: 'svarness-ada',
		status: 'running',
		labels: { 'svarness.scope': 'svarness', 'svarness.name': 'ada' },
		toolbox_proxy_url: 'https://toolbox.example',
	};

	using send = vi
		.spyOn(globalThis, 'fetch')
		.mockImplementation(async (input) => {
			const url = new URL(
				input instanceof Request ? input.url : String(input),
			);

			if (url.pathname === '/sandboxes/search')
				return Response.json({
					sandboxes: [remote],
					next_cursor: null,
				});

			if (url.pathname === '/sandboxes/sbx_1/access-token')
				return Response.json({
					access_token: 'sbx_tok_1',
					token_type: 'Bearer',
					expires_at: new Date(Date.now() + 3_600_000).toISOString(),
					operations: ['toolbox'],
				});

			return Response.json(remote);
		});

	const controller = new AbortController();

	const entries = builtin_providers(async (url, init) => {
		const request = new Request(url, init);
		const parsed = new URL(request.url);

		expect(`${parsed.origin}${parsed.pathname}`).toBe(
			'https://toolbox.example/sbx_1/processes',
		);
		expect(request.headers.get('Authorization')).toBe(
			'Bearer sbx_tok_1',
		);
		expect(await request.json()).toMatchObject({ timeoutMs: 60_000 });
		controller.abort();
		request.signal.throwIfAborted();

		return Response.json({});
	});

	const create = await entries
		.find((entry) => entry.id === 'daytona')!
		.load();

	const provider = create({ folder: '.', key: 'synthetic' });

	await expect(
		provider.open('ada', controller.signal),
	).rejects.toMatchObject({ name: 'AbortError' });
	expect(send).toHaveBeenCalledTimes(3);
});

test.each(sandbox_providers)(
	'$id loads its own adapter',
	async (entry) => {
		const folder = await mkdtemp(
			join(tmpdir(), 'svarness-providers-'),
		);

		try {
			const create = await entry.load();
			const provider = create({ folder, key: 'user:synthetic' });

			expect(provider.id).toBe(entry.id);
		} finally {
			await rm(folder, { recursive: true, force: true });
		}
	},
);
