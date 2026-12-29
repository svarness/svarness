import { user_folders } from '@svarness/app/extensions/files';
import { UserExtensions } from '@svarness/app/extensions/registry';
import {
	fields,
	Settings,
} from '@svarness/app/settings/settings.svelte';
import { themes } from '@svarness/presentation';
import { open_settings } from '@svarness/settings';
import { open_database } from '@svarness/sqlite';
import { temp_folder } from '@svarness/test-support';
import { mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { flushSync } from 'svelte';
import { expect, test, vi } from 'vite-plus/test';
import { load_user_extensions } from '../index.ts';

test('extensions see the selected palette immediately and until their context ends', async () => {
	using db = open_database(':memory:');
	const settings = new Settings(open_settings(db));
	const cwd = temp_folder('watch-theme-');

	const slot = load_user_extensions({
		cwd,
		auth_path: join(cwd, 'auth.json'),
	});

	await slot.ready;
	slot.host = { theme: () => settings.active_theme };
	const turn = new AbortController();
	const listener = vi.fn();
	slot.context(turn.signal, 'test').ui.watch_theme(listener);
	expect(listener).toHaveBeenCalledWith(themes[0]);
	flushSync(() => {
		settings.theme = themes[1].name;
	});
	turn.abort();
	flushSync(() => {
		settings.theme = themes[0].name;
	});
	expect(listener).toHaveBeenCalledTimes(2);
	expect(listener).toHaveBeenLastCalledWith(themes[1]);
	slot.found.dispose();
});

test('a theme extension can be added, edited and removed without losing the saved choice', async () => {
	const tmp = temp_folder('theme-extension-');

	using db = open_database(':memory:');
	const store = open_settings(db);
	const auth_path = join(tmp, 'auth.json');
	const folder = user_folders(auth_path).path;
	mkdirSync(folder);
	const file = join(folder, 'desk.mjs');

	const save = (keyword: string) =>
		writeFileSync(
			file,
			`export default api => api.register_theme({ name: 'Desk', base: 'Paper', syntax: { keyword: '${keyword}' } })`,
		);

	const open = async () => {
		const settings = new Settings(store);

		const slot = load_user_extensions({
			auth_path,
			cwd: tmp,
			add_themes: (registered) => settings.add_themes(registered),
		});

		await slot.ready;
		expect(slot.found.failed).toEqual([]);

		return settings;
	};

	save('#aabbcc');
	const first = await open();
	expect(
		first.choices(fields.find((f) => f.key === 'theme')!),
	).toContainEqual({ value: 'Desk', label: 'Desk' });
	first.set('theme', 'Desk');
	expect(first.active_theme).toMatchObject({
		...themes[1],
		name: 'Desk',
		syntax: { ...themes[1].syntax, keyword: '#aabbcc' },
	});
	save('#112233');
	expect((await open()).active_theme.syntax.keyword).toBe('#112233');
	unlinkSync(file);
	expect((await open()).active_theme).toBe(themes[0]);
	save('#223344');
	expect((await open()).active_theme.name).toBe('Desk');
});

test('token styles and browser typography leave inherited colours intact', async () => {
	const found = new UserExtensions();
	const settings = new Settings();
	found.add_themes = (registered) => settings.add_themes(registered);

	const style = {
		name: 'Desk',
		styles: { comment: { italic: true }, function: { bold: true } },
		typography: {
			family: 'Victor Mono',
			ligatures: false,
			weight: 450,
		},
	};

	await found.register((api) => api.register_theme(style));
	settings.theme = style.name;
	expect(settings.active_theme).toMatchObject({
		...themes[0],
		...style,
	});
});

test('theme registration validates before publishing anything from the file', async () => {
	const found = new UserExtensions();
	const settings = new Settings();
	found.add_themes = (registered) => settings.add_themes(registered);
	await found.register((api) => api.register_theme({ name: 'Desk' }));

	for (const invalid of [
		{ name: themes[0].name },
		{ name: 'Desk' },
		{ name: 'Pending' },
		{ name: 'Unknown base', base: 'nope' },
		{ name: 'Bad color', markup: { link: 'red' } },
		{ name: 'Bad font', typography: { family: '"; color: red' } },
		{ name: 'Bad weight', typography: { weight: 1001 } },
	]) {
		await expect(
			found.register((api) => {
				api.register_theme({ name: 'Pending' });
				api.register_theme(invalid);
			}),
		).rejects.toThrow();
	}

	expect(settings.palettes.map((t) => t.name)).toEqual([
		...themes.map((t) => t.name),
		'Desk',
	]);
});
