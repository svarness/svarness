import { ExtensionSettings } from '@svarness/app/settings/extension/settings.svelte';
import { open_test_session } from '@svarness/app/test/session';
import type { HarnessApi } from '@svarness/domain/harness-api';
import { open_settings, type SettingsStore } from '@svarness/store';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { extension_workspace } from '../../test/extensions.ts';
import { UserSlot } from './index.ts';

function open(store?: SettingsStore) {
	const slot = new UserSlot({
		cwd: '.',
		auth_path: 'auth.json',
		extensions: new ExtensionSettings(store),
	});

	onTestFinished(() => slot.found.dispose());

	return slot;
}

test('without a database handlers share detached JSON only within their entry and host', async () => {
	const slot = open();
	const file = '/example.ts';
	const state = { items: [1] };
	await slot.found.register((api) => {
		api.register_command({
			name: 'remember',
			description: 'Save the current list',
			run: (_, ctx) => ctx.storage.set('list', state),
		});
	}, file);
	await slot.run('remember', '');
	state.items.push(2);
	const storage = slot.context(undefined, file).storage;
	const saved = storage.get('list');
	expect(saved).toEqual({ items: [1] });
	expect(storage.get('list')).not.toBe(saved);
	const other = slot.context(undefined, '/other.ts').storage;
	const fresh = open().context(undefined, file).storage;
	expect(other.get('list')).toBeUndefined();
	expect(fresh.get('list')).toBeUndefined();
	storage.delete('list');
	expect(storage.get('list')).toBeUndefined();
});

test('reopening follows the installed entry identity without touching core settings', () => {
	const file = join(extension_workspace().cwd, 'settings.json');
	const id = '/npm-example/dist/index.js';

	{
		const store = open_settings(file);
		store.set_setting('theme', 'dark');
		const first = open(store);
		first.found.package_ids.set('/v1/index.js', id);
		const before = first.context(undefined, '/v1/index.js').storage;
		before.set('theme', false);
		before.set('count', 0);
		before.set('note', null);
		first.found.dispose();
	}

	const store = open_settings(file);
	const next = open(store);
	next.found.package_ids.set('/v2/index.js', id);
	next.found.package_ids.set(
		'/v2/other.js',
		'/npm-example/dist/other.js',
	);

	const after = next.context(undefined, '/v2/index.js').storage;
	const other = next.context(undefined, '/v2/other.js').storage;
	expect(other.get('theme')).toBeUndefined();
	expect(after.get('theme')).toBe(false);
	expect(after.get('count')).toBe(0);
	expect(after.get('note')).toBeNull();
	after.delete('theme');
	expect(after.get('theme')).toBeUndefined();
	expect(store.get_setting('theme')).toBe('dark');
});

test('cancelled turns, switched sessions and disposed extensions cannot change saved state', () => {
	const { session, close } = open_test_session();
	onTestFinished(close);
	const store = open_settings(':memory:');
	const file = '/example.ts';
	const slot = open(store);
	slot.session_signal = () => session.services.session_signal!();
	const turn = new AbortController();
	const hook = slot.context(turn.signal, file).storage;
	const old = slot.context(undefined, file).storage;
	old.set('value', 'first');
	turn.abort();
	expect(() => hook.delete('value')).toThrow();
	expect(old.get('value')).toBe('first');

	session.services.new_session();
	const current = slot.context(undefined, file).storage;
	current.set('value', 'new');
	expect(() => old.set('value', 'old')).toThrow();
	expect(current.get('value')).toBe('new');

	slot.found.dispose();
	expect(() => current.delete('value')).toThrow();
	const next = open(store);
	const saved = next.context(undefined, file).storage;
	expect(saved.get('value')).toBe('new');
});

test('an extension reads at setup the secret its own handlers store, and no other file sees it', async () => {
	const { cwd, auth_path } = extension_workspace();
	const slot = new UserSlot({ cwd, auth_path });
	onTestFinished(() => slot.found.dispose());
	const file = join(cwd, 'keys.ts');
	let own!: HarnessApi['secrets'];
	let other!: HarnessApi['secrets'];
	await slot.found.register((api) => {
		own = api.secrets;
	}, file);
	await slot.found.register(
		(api) => {
			other = api.secrets;
		},
		join(cwd, 'other.ts'),
	);
	await slot
		.context(undefined, file)
		.secrets.set('key', 'test-value');
	expect(await own.get('key')).toBe('test-value');
	expect(await other.get('key')).toBeUndefined();
	await own.delete('key');
	expect(
		await slot.context(undefined, file).secrets.get('key'),
	).toBeUndefined();
});
