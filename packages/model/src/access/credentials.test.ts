import { type OAuthCredential } from '@svarness/ai';
import {
	scripted_assistant_message,
	scripted_provider,
} from '@svarness/ai/testing';
import {
	mkdtempDisposableSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { file_credentials } from './credentials.ts';
import { open_model_access } from './index.ts';

function existing_file(text: string) {
	const dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-credentials-'),
	);

	onTestFinished(() => dir.remove());
	const path = join(dir.path, 'auth.json');
	writeFileSync(path, text, { mode: 0o600 });

	return path;
}

test('two sessions share a single token rotation and close waits for persistence', async () => {
	const first: OAuthCredential = {
		type: 'oauth',
		refresh: 'old',
		access: 'expired',
		expires: 0,
		accountId: 'app',
	};

	const other = {
		type: 'api_key',
		key: 'test',
		env: { ZONE: 'west' },
	};

	const path = existing_file(
		JSON.stringify({ scripted: first, other }),
	);

	const next = {
		...first,
		refresh: 'new',
		access: 'valid',
		expires: Date.now() + 3_600_000,
	};

	const started = Promise.withResolvers<void>();
	const finish = Promise.withResolvers<void>();
	const scripted = scripted_provider();
	let rotations = 0;

	const provider = {
		...scripted.provider,
		auth: {
			oauth: {
				name: 'Test',
				login: async () => first,
				async refresh(current: OAuthCredential) {
					rotations++;
					started.resolve();
					await finish.promise;

					return { ...current, ...next };
				},
				toAuth: async (value: OAuthCredential) => ({
					apiKey: value.access,
				}),
			},
		},
	};

	const one = await open_model_access({ auth_path: path });
	const two = await open_model_access({ auth_path: path });
	scripted.set_responses([
		scripted_assistant_message('ok'),
		scripted_assistant_message('ok'),
	]);

	function request(access: typeof one) {
		access.register(provider);

		return access
			.stream(
				scripted.get_model(),
				{ messages: [] },
				{ sessionId: 'rotate' },
			)
			.result();
	}

	const a = request(one);
	await started.promise;
	const b = request(two);

	const closed = one
		.close()
		.then(() => JSON.parse(readFileSync(path, 'utf8')));

	await a;
	finish.resolve();
	expect(await closed).toEqual({ scripted: next, other });
	expect((await b).stopReason).toBe('stop');
	expect(rotations).toBe(1);
	await two.close();
});

test('a malformed file is never overwritten and errors do not quote secrets', async () => {
	const text = '{"openai":{"key":"not-for-logs"}';
	const path = existing_file(text);
	const access = await open_model_access({ auth_path: path });
	expect(access.auth_error).toContain('Check the file format');
	expect(access.auth_error).not.toContain('not-for-logs');
	await expect(access.logout('openai')).rejects.toThrow(
		'Check the file format',
	);
	expect(readFileSync(path, 'utf8')).toBe(text);
});

test('listing accounts does not run a key helper or expose its result', async () => {
	const path = existing_file('{}');
	const marker = `${path}.called`;
	const key = `!echo called >> "${marker}" && echo from-helper`;
	const entry = { type: 'api_key', key };
	writeFileSync(path, JSON.stringify({ test: entry }));
	const { store } = file_credentials(path);

	expect(await store.list()).toEqual([
		{ providerId: 'test', type: 'api_key' },
	]);
	expect(() => readFileSync(marker)).toThrow(/ENOENT/);

	for (const value of await Promise.all([
		store.read('test'),
		store.read('test'),
	]))
		expect(value).toEqual({ ...entry, key: 'from-helper' });

	expect(readFileSync(marker, 'utf8').trim()).toBe('called');
});

test('reading a stored key expands provider variables without persisting their values', async () => {
	const entry = {
		type: 'api_key',
		key: '${PREFIX}$$$END',
		env: { PREFIX: 'abc', END: 'xyz' },
	};

	const path = existing_file(JSON.stringify({ test: entry }));
	const { store } = file_credentials(path);
	expect(await store.read('test')).toEqual({
		...entry,
		key: 'abc$xyz',
	});
	await store.modify('another', async () => ({
		type: 'api_key',
		key: 'second',
	}));
	expect(JSON.parse(readFileSync(path, 'utf8')).test).toEqual(entry);
});
