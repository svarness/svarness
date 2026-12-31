import { Settings } from '@svarness/app/settings/settings.svelte';
import { temp_folder } from '@svarness/domain/testing';
import { default_role, read_role, role_path } from '@svarness/model';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { expect, test } from 'vite-plus/test';
import SettingsPanel from './settings/panel.svelte';

for (const width of [52, 100])
	test(`personal role opens, cancels, creates and edits at ${width} columns`, async () => {
		const dir = temp_folder('role-editor-');
		const previous = process.env.XDG_CONFIG_HOME;
		process.env.XDG_CONFIG_HOME = dir;
		const path = role_path();

		const ui = await testRender(SettingsPanel, {
			width,
			height: 24,
			kittyKeyboard: true,
			props: {
				settings: new Settings(),
				theme: themes[0],
				onclose() {},
			},
		});

		const keys = ui.mockInput;

		const open = async () => {
			await ui.waitForFrame((s) => s.includes('› Personal role'));
			keys.pressEnter();
		};

		try {
			await keys.typeText('personal');
			await open();
			await ui.waitForFrame((s) => s.includes('Create role.md?'));
			keys.pressEscape();
			expect(read_role(path)).toBeUndefined();
			await open();
			await ui.waitForFrame((s) => s.includes('^S create'));
			keys.pressKey('s', { ctrl: true });
			await ui.waitForFrame((s) => s.includes('› Personal role'));
			expect(read_role(path)).toBe(default_role);
			await open();
			await ui.waitForFrame((s) => s.includes('^S save'));
			keys.pressKey('a', { ctrl: true });
			await keys.typeText('Review changes.');
			keys.pressKey('s', { ctrl: true });
			await ui.waitForFrame((s) => s.includes('› Personal role'));
			expect(read_role(path)).toBe('Review changes.');
		} finally {
			await ui.dispose();

			if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
			else process.env.XDG_CONFIG_HOME = previous;
		}
	});
