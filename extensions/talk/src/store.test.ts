import { join } from 'node:path';
import type { ExtensionPrivateFile } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { talk_file } from './store.ts';
import { Talk } from './talk.ts';
import { memory_secrets } from './test/fakes.ts';

const saved = {
	enabled: true,
	provider: 'deepgram',
	providers: {
		deepgram: { model: 'nova', language: 'en' },
		'openai-compatible': { endpoint: 'https://speech.example/v1' },
	},
	shortcut: 'space',
};

const stored_keys = {
	deepgram: 'test-token',
	'openai-compatible': 'inactive-token',
};

async function fixture(
	text = JSON.stringify(saved),
	keys: Record<string, string> = stored_keys,
) {
	const file: ExtensionPrivateFile = {
		path: join('config', 'talk.json'),
		read: () => text,
		write: () => {
			throw new Error('Expected a locked update');
		},
		update(change) {
			text = change(text);
		},
	};

	const private_file = vi.fn(() => file);
	const secrets = memory_secrets(keys);

	const start = async () => {
		const talk = new Talk({
			file: talk_file('config', { private_file }),
			secrets,
			env: {},
		});

		await talk.load();

		return talk;
	};

	return { file, private_file, secrets, start };
}

test('startup loads keys from secrets without rewriting talk.json or reading keys from it', async () => {
	const { file, private_file, start } = await fixture(
		JSON.stringify({
			...saved,
			providers: {
				...saved.providers,
				'openai-compatible': { key: 'legacy-file-key' },
			},
		}),
		{ deepgram: 'test-token' },
	);

	const before = file.read();

	for (let i = 0; i < 2; i++) {
		const talk = await start();
		expect(talk.status()).toMatchObject({
			enabled: true,
			provider: { id: 'deepgram' },
			model: 'nova',
			key_source: 'stored',
		});
		expect(
			talk
				.providers()
				.find((s) => s.provider.id === 'openai-compatible')
				?.key_source,
		).toBeUndefined();
	}

	expect(private_file.mock.calls).toEqual([[file.path], [file.path]]);
	expect(file.read()).toBe(before);
});

test('switching uses the latest keys, then forget removes only keys and disables Talk', async () => {
	const { file, secrets, start } = await fixture();
	const talk = await start();
	talk.status();
	await (
		await start()
	).setup({
		provider: 'deepgram',
		key: 'replacement',
	});
	expect(secrets.values.get('deepgram')).toBe('replacement');
	expect(
		await talk.setup({ provider: 'openai-compatible' }),
	).toMatchObject({
		endpoint: 'https://speech.example/v1',
		key_source: 'stored',
	});
	talk.enable(false);
	expect(JSON.parse(file.read())).toEqual({
		...saved,
		enabled: false,
		provider: 'openai-compatible',
	});
	expect(await talk.forget()).toBe(true);
	expect(JSON.parse(file.read())).toEqual({
		...saved,
		enabled: false,
		provider: 'openai-compatible',
	});
	expect([...secrets.values]).toEqual([]);
	expect((await start()).status().key_source).toBeUndefined();
});

test('a key is written to secrets and never to talk.json', async () => {
	const { file, secrets, start } = await fixture(
		JSON.stringify(saved),
		{},
	);

	const talk = await start();
	await talk.setup({ provider: 'deepgram', key: 'brand-new-key' });
	expect(secrets.values.get('deepgram')).toBe('brand-new-key');
	expect(file.read()).not.toContain('brand-new-key');
	expect(talk.status().key_source).toBe('stored');
});

test('a rejected key leaves the previous endpoint and settings intact', async () => {
	const { file, secrets, start } = await fixture();
	const talk = await start();
	await talk.setup({ provider: 'openai-compatible' });
	const before = talk.enable(false);
	const text = file.read();
	vi.spyOn(secrets, 'set').mockRejectedValueOnce(
		new Error('Rejected'),
	);

	await expect(
		talk.setup({
			provider: 'openai-compatible',
			endpoint: 'https://new.example/v1',
			model: 'new-model',
			key: 'replacement',
		}),
	).rejects.toThrow('Rejected');

	expect(file.read()).toBe(text);
	expect(talk.status()).toEqual(before);
	expect((await start()).status()).toEqual(before);
});

test('interrupted replacement leaves the previous sign-in usable until retry', async () => {
	const { file, secrets, start } = await fixture();
	const talk = await start();
	vi.spyOn(file, 'update').mockImplementationOnce((change) => {
		change(file.read());
		throw new Error('Interrupted');
	});

	const replace = () =>
		talk.setup({ provider: 'deepgram', key: 'retry' });

	await expect(replace()).rejects.toThrow('Interrupted');
	expect(file.read()).toBe(JSON.stringify(saved));
	expect(secrets.values.get('deepgram')).toBe('test-token');
	expect(talk.status().ready).toBe(true);
	await replace();
	expect(secrets.values.get('deepgram')).toBe('retry');
});

test('a malformed entry does not hide or erase a sibling sign-in', async () => {
	const providers = {
		...saved.providers,
		broken: { model: 42 },
		unknown: null,
		constructor: { model: 'custom' },
	};

	const { file, start } = await fixture(
		JSON.stringify({ ...saved, providers }),
	);

	const talk = await start();
	expect(talk.status().ready).toBe(true);
	talk.enable(false);
	expect(JSON.parse(file.read()).providers).toEqual(providers);
	await talk.forget();
	expect(JSON.parse(file.read()).providers).toEqual(providers);
});

test('setup cannot replace a malformed provider', async () => {
	const providers = {
		...saved.providers,
		deepgram: { model: 42 },
	};

	const text = JSON.stringify({ ...saved, providers });
	const { file, secrets, start } = await fixture(text);

	await expect(
		(await start()).setup({ provider: 'deepgram', key: 'new-key-1' }),
	).rejects.toThrow();
	expect(file.read()).toBe(text);
	expect(secrets.values.get('deepgram')).toBe('test-token');
});

test.each([
	'{"key":"synthetic"',
	'[]',
	'{"providers":null}',
	'{"providers":[]}',
])(
	'mutations do not overwrite unreadable settings: %s',
	async (text) => {
		const { file, secrets, start } = await fixture(text);
		const talk = await start();
		expect(talk.error).toBe('Invalid talk.json.');
		expect(() => talk.enable(true)).toThrow();
		await expect(talk.forget()).rejects.toThrow();
		await expect(
			talk.setup({ provider: 'deepgram', key: 'new-key-1' }),
		).rejects.toThrow();
		expect(file.read()).toBe(text);
		expect(secrets.values.get('deepgram')).toBe('test-token');
	},
);
