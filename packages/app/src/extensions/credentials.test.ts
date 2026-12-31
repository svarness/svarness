import { min_known_length } from '@svarness/local';
import * as live from '@svarness/model';
import {
	existsSync,
	linkSync,
	mkdirSync,
	mkdtempDisposableSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { log_redactor } from '../observe.ts';
import {
	extension_secrets,
	private_file,
	stored_extension_secrets,
} from './credentials.ts';

function secret_fixture() {
	const root = mkdtempDisposableSync(join(tmpdir(), 'svarness-ext-'));
	onTestFinished(() => root.remove());
	const dir = join(root.path, 'config');
	const auth = join(dir, 'auth.json');
	const path = join(dir, 'extension-secrets.json');
	const controller = new AbortController();
	const owner = join(root.path, 'one', 'index.ts');

	const open = (file = owner) =>
		extension_secrets(auth, file, controller.signal);

	return {
		dir,
		path,
		auth,
		controller,
		open,
		store: open(),
		other: open(join(root.path, 'two', 'index.ts')),
		mask: log_redactor(live, { auth_path: auth }),
	};
}

test('private files keep credential protections on both read and write', () => {
	const { dir } = secret_fixture();
	const file = private_file(join(dir, 'voice.json'));
	expect(existsSync(dir)).toBe(false);
	file.write('synthetic value');
	expect(file.read()).toBe('synthetic value');
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(statSync(file.path).mode & 0o777).toBe(0o600);
	renameSync(file.path, file.path + '.backup');
	symlinkSync(file.path + '.backup', file.path);
	expect(() => file.read()).toThrow('symbolic link');
	expect(() => file.write('replacement')).toThrow('symbolic link');
	expect(readFileSync(file.path, 'utf8')).toBe('synthetic value');
});

test('private updates preserve committed text on failure and release the writer lock', () => {
	const { dir } = secret_fixture();
	const path = join(dir, 'values.json');
	const first = private_file(path);
	const second = private_file(path);
	first.write('old');
	const before = statSync(path);
	expect(() =>
		first.update((text) => {
			expect(second.read()).toBe(text);
			throw new Error('synthetic private data');
		}),
	).toThrow(`Cannot write ${path}.`);
	second.update((text) => text);
	expect(statSync(path).ino).toBe(before.ino);
	first.update((text) => text + '-new');
	expect(second.read()).toBe('old-new');
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(readdirSync(dir)).toEqual(['values.json']);
});

const providers = {
	one: { key: 'synthetic-speech-key' },
	two: { model: 'model-label' },
};

const keys = {
	'docker-cloud': 'person:synthetic-docker-token',
	daytona: 'synthetic-daytona-key',
	retired: 'synthetic-retired-key',
};

const tokens = {
	access_token: 'synthetic-access-value',
	refresh_token: 'synthetic-refresh-value',
};

const servers = {
	local: { tokens, tokensExpireAt: 'invalid' },
	other: {},
};

test.each([
	['talk.json', { enabled: false, providers }, [providers.one.key]],
	['sandboxes.json', { keys }, Object.values(keys)],
	['mcp-auth.json', { servers }, Object.values(tokens)],
] as const)(
	'stored secrets in %s stay masked without loaded extensions',
	(name, config, secrets) => {
		const { dir, mask } = secret_fixture();
		mkdirSync(dir);
		const path = join(dir, name);
		const saved = JSON.stringify(config);
		writeFileSync(path, saved);

		for (const value of secrets)
			expect(mask(value)).not.toContain(value);
		expect(mask('model-label')).toBe('model-label');
		expect(readFileSync(path, 'utf8')).toBe(saved);
		writeFileSync(path, 'not json');

		for (const value of secrets) expect(mask(value)).toBe(value);
	},
);

test('oversized runtime credentials and stored keys stay masked together', async () => {
	const { store, auth } = secret_fixture();
	const secret = 'stored-example-value';
	const large = 'x'.repeat(100_000);
	await store.set('current', secret);

	const mask = log_redactor(live, { auth_path: auth }, () => [large]);
	expect(mask('ordinary output')).toBe('ordinary output');
	expect(mask(`before ${large} and ${secret} after`)).toBe(
		'before [REDACTED:Known Secret] and [REDACTED:Known Secret] after',
	);
});

test('unused contexts, missing reads, deletes and masking create nothing', async () => {
	const { dir, store, mask } = secret_fixture();
	expect(await store.get('access')).toBeUndefined();
	await store.delete('access');
	expect(mask('regular text')).toBe('regular text');
	expect(existsSync(dir)).toBe(false);
});

test('a name belongs to one absolute registration path, never to a provider', async () => {
	const { dir, auth, path, store, open, other } = secret_fixture();
	const model = '{"openai":{"type":"api_key","key":"model-secret"}}';
	mkdirSync(dir);
	writeFileSync(auth, model);
	expect(await store.get('openai')).toBeUndefined();
	await store.set('openai', 'first-key');
	await store.set('__proto__', 'second-key');
	await store.set('../auth.json', 'third-key');
	expect(await other.get('openai')).toBeUndefined();
	await other.set('openai', 'other-key');
	await other.delete('__proto__');
	await store.set('openai', 'replacement-key');
	expect(await open().get('openai')).toBe('replacement-key');
	expect(await store.get('__proto__')).toBe('second-key');
	expect(await store.get('../auth.json')).toBe('third-key');
	await store.delete('openai');
	expect(await open().get('openai')).toBeUndefined();
	expect(await other.get('openai')).toBe('other-key');
	expect(readFileSync(auth, 'utf8')).toBe(model);
	expect(readdirSync(dir).sort()).toEqual([
		'auth.json',
		'extension-secrets.json',
	]);
	expect(statSync(dir).mode & 0o777).toBe(0o700);
	expect(statSync(path).mode & 0o777).toBe(0o600);
});

test('invalid names, unmaskable secrets and aborted handles cannot write', async () => {
	const { open, store, controller, dir } = secret_fixture();
	const secret = 'x'.repeat(min_known_length);
	await expect(open('').set('key', secret)).rejects.toThrow();
	await expect(store.set(' ', secret)).rejects.toThrow();
	await expect(store.set('key', secret.slice(1))).rejects.toThrow();
	controller.abort();
	await expect(store.set('key', secret)).rejects.toThrow();
	await expect(store.get('key')).rejects.toThrow();
	await expect(store.delete('key')).rejects.toThrow();
	expect(existsSync(dir)).toBe(false);
});

test('writers wait for an in-flight replacement; masking reads committed values only', async () => {
	const { path, store, mask, other } = secret_fixture();
	const old = 'x'.repeat(min_known_length);
	const next = 'another-opaque-value';
	await store.set('key', old);
	const temp = `${path}.tmp`;
	writeFileSync(temp, readFileSync(path, 'utf8').replace(old, next));
	const pending = other.set('key', 'other-opaque-value');
	expect(mask(old)).not.toContain(old);
	expect(mask(next)).toBe(next);
	renameSync(temp, path);
	await pending;
	expect(await store.get('key')).toBe(next);
	expect(mask(next)).not.toContain(next);
	expect(mask('other-opaque-value')).not.toContain(
		'other-opaque-value',
	);
	expect(mask(old)).toBe(old);
});

test('aborting a waiting writer leaves the existing write alone', async () => {
	const { controller, store, other, path } = secret_fixture();
	await store.set('key', 'original-value');
	const temp = `${path}.tmp`;
	writeFileSync(temp, 'in progress');
	const pending = other.set('key', 'next-value');
	controller.abort();
	await expect(pending).rejects.toThrow();
	expect(readFileSync(temp, 'utf8')).toBe('in progress');
	expect(readFileSync(path, 'utf8')).toContain('original-value');
});

test.each([
	'',
	'[]',
	'{"leaked-value":',
	'{"entries":["leaked-value"]}',
])(
	'malformed data is neither quoted in errors nor overwritten (%#)',
	async (json) => {
		const { dir, path, store } = secret_fixture();
		mkdirSync(dir);
		writeFileSync(path, json);
		const error = /^Invalid extension secrets file\.$/;
		await expect(store.get('key')).rejects.toThrow(error);
		await expect(store.set('key', 'replacement')).rejects.toThrow(
			error,
		);
		await expect(store.delete('key')).rejects.toThrow(error);
		expect(readFileSync(path, 'utf8')).toBe(json);
	},
);

test.each(['file', 'directory', 'hard link'])(
	'neither handlers nor masking follow a linked %s',
	async (kind) => {
		const { store, auth, dir, path } = secret_fixture();
		await store.set('key', 'original-value');

		if (kind === 'directory') {
			renameSync(dir, `${dir}-real`);
			symlinkSync(`${dir}-real`, dir);
		} else {
			renameSync(path, auth);

			if (kind === 'file') symlinkSync(auth, path);
			else linkSync(auth, path);
		}

		expect(stored_extension_secrets(auth)).toEqual([]);
		await expect(store.get('key')).rejects.toThrow(/Unsafe/);
		await expect(store.set('key', 'replacement')).rejects.toThrow(
			/Unsafe/,
		);
		expect(readFileSync(path, 'utf8')).toContain('original-value');
	},
);
