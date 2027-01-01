import {
	mkdtempDisposableSync,
	readFileSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { open_settings } from './settings.ts';

test('in-memory settings are stored, replaced and removed without touching disk', () => {
	const store = open_settings(':memory:');
	expect(store.get_setting('theme')).toBeUndefined();
	store.set_setting('theme', 'dark');
	store.set_setting('theme', 'light');
	store.set_setting('model', 'x');
	store.set_setting('model', undefined);
	expect(store.get_setting('theme')).toBe('light');
	expect(store.get_setting('model')).toBeUndefined();
});

test('file-backed settings persist as private JSON and survive reopen', () => {
	using dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-settings-'),
	);

	const file = join(dir.path, 'nested', 'settings.json');
	const store = open_settings(file);
	expect(store.get_setting('theme')).toBeUndefined();
	store.set_setting('theme', 'dark');
	store.set_setting('theme', 'light');
	store.set_setting('model', 'x');
	store.set_setting('model', undefined);

	expect(statSync(join(dir.path, 'nested')).mode & 0o777).toBe(0o700);
	expect(statSync(file).mode & 0o777).toBe(0o600);
	expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({
		theme: 'light',
	});

	const reopened = open_settings(file);
	expect(reopened.get_setting('theme')).toBe('light');
	expect(reopened.get_setting('model')).toBeUndefined();
});

test('corrupt settings JSON throws instead of silently wiping user settings', () => {
	using dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-settings-bad-'),
	);

	const file = join(dir.path, 'settings.json');
	writeFileSync(file, 'not valid json');
	expect(() => open_settings(file)).toThrow(
		'is not a JSON object of string settings',
	);
	writeFileSync(file, '{"theme": 42}');
	expect(() => open_settings(file)).toThrow(
		'is not a JSON object of string settings',
	);
});
