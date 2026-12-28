import { expect, it, onTestFinished, vi } from 'vite-plus/test';
import { discover_inventories } from './inventories.ts';
import { inventory_summary } from './inventory-report.ts';

const file = '@svarness-talk-0.3.0-linux-x64.cdx.json';
const url = `https://github.com/svarness/svarness/releases/download/svarness%400.26.0/${encodeURIComponent(file)}`;
const integrity = `sha512-${btoa('\0'.repeat(64))}`;

const property = (name: string, value: string) => ({
	name: `svarness:${name}`,
	value,
});

const text = JSON.stringify({
	bomFormat: 'CycloneDX',
	specVersion: '1.5',
	metadata: {
		component: {
			name: '@svarness/talk',
			version: '0.3.0',
			properties: [],
			hashes: [{ alg: 'SHA-512', content: '00'.repeat(64) }],
		},
		properties: [
			property('archive', '@svarness-talk-0.3.0.tgz'),
			property('integrity', integrity),
			property('revision', 'a'.repeat(40)),
			property('modified', 'false'),
			property('platform', 'linux-x64'),
		],
	},
	components: [
		{
			name: 'example',
			version: '1.0.0',
			properties: [property('review', 'Check licence')],
		},
	],
});

it('follows release pages and reuses verified assets without confusing the release tag with the package version', async () => {
	const digest =
		'sha256:' +
		new Uint8Array(
			await crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(text),
			),
		).toHex();

	const asset = { name: file, browser_download_url: url, digest };

	const github = vi.fn(async (input: string) => {
		if (input === url) return new Response(text);

		if (new URL(input).searchParams.get('page') === '1')
			return Response.json(
				[
					{ draft: true, assets: [asset] },
					{
						draft: false,
						assets: [
							{ name: 'source.zip', browser_download_url: 'other' },
						],
					},
				],
				{
					headers: {
						Link: '<https://api.github.com/next>; rel="next"',
					},
				},
			);

		return Response.json([{ draft: false, assets: [asset] }]);
	});

	vi.stubGlobal('fetch', github);
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	const reports = await discover_inventories();
	expect(reports).toMatchObject([
		{
			file,
			url,
			integrity,
			name: '@svarness/talk',
			version: '0.3.0',
			count: 1,
			review: ['example@1.0.0: Check licence'],
		},
	]);
	expect(await discover_inventories(reports)).toEqual(reports);
	expect(
		github.mock.calls.filter(([input]) => input === url),
	).toHaveLength(1);
	asset.digest = 'sha256:changed';
	await expect(discover_inventories(reports)).rejects.toThrow(
		'digest mismatch',
	);
});

it('rejects disagreement between the SHA-512 hash and npm integrity', () => {
	expect(() =>
		inventory_summary(text.replace(integrity, 'sha512-incorrect')),
	).toThrow();
});
