import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { themes } from '@svarness/presentation';
import { expect, test } from 'vite-plus/test';
import { sync_terminal_background } from './terminal-background.svelte.ts';
import { render_app } from './test/app.ts';
import { mark_accent } from './test/selection.ts';

async function render_chooser(
	saved: string,
	width = 70,
	height = 30,
) {
	const writes: (string | undefined)[] = [];

	const settings = new Settings({
		get_setting: (key) => (key === 'theme' ? saved : undefined),
		set_setting: (key, value) => {
			if (key === 'theme') writes.push(value);
		},
	});

	const chat = new Conversation({ model: { async reply() {} } });

	const ui = await render_app(chat, { width, height, settings });

	return {
		settings,
		writes,
		renderer: ui.renderer,
		keys: ui.mockInput,
		mouse: ui.mockMouse,
		selected: (name: string) =>
			ui.waitForFrame((s) => s.includes(`› ${name}`)),
		closed: () => ui.waitForFrame((s) => !s.includes('›')),
		async [Symbol.asyncDispose]() {
			await ui.dispose();
			chat.dispose();
		},
	};
}

test('F6 previews without saving; Escape restores the personal theme and Enter keeps the preview', async () => {
	const personal = { ...themes[0], name: 'Desk', accent: '#77bbcc' };
	mark_accent(personal.accent);
	await using ui = await render_chooser(personal.name);
	ui.settings.add_themes([personal]);

	ui.keys.pressKey('F6');
	await ui.selected(personal.name);
	ui.keys.pressArrow('down');
	ui.keys.pressArrow('down');
	await ui.selected(themes[1].name);
	expect(ui.settings.active_theme).toBe(themes[1]);
	ui.keys.pressEscape();
	await ui.closed();
	expect(ui.settings.active_theme).toBe(personal);
	expect(ui.writes).toEqual([]);

	ui.keys.pressKey('F6');
	await ui.selected(personal.name);
	ui.keys.pressArrow('up');
	ui.keys.pressArrow('up');
	await ui.selected(themes[2].name);
	ui.keys.pressEnter();
	await ui.closed();
	expect(ui.settings.active_theme).toBe(themes[2]);
	expect(ui.writes).toEqual([themes[2].name]);
});

function terminal_colors(
	ui: Awaited<ReturnType<typeof render_chooser>>,
	original: string | null,
) {
	const output: string[] = [];
	ui.renderer.getPalette = async () => ({
		palette: [],
		defaultBackground: original,
		defaultForeground: null,
		cursorColor: null,
		mouseForeground: null,
		mouseBackground: null,
		tekForeground: null,
		tekBackground: null,
		highlightBackground: null,
		highlightForeground: null,
	});
	ui.renderer.nativeScene.driver.write = (bytes) => {
		output.push(Buffer.from(bytes).toString());

		return true;
	};

	const close = sync_terminal_background(ui.renderer, ui.settings);

	return { output, close };
}

async function cancel_preview(
	ui: Awaited<ReturnType<typeof render_chooser>>,
) {
	ui.keys.pressKey('F6');
	await ui.selected(themes[0].name);
	ui.keys.pressArrow('down');
	await ui.selected(themes[1].name);
	ui.keys.pressEscape();
	await ui.closed();
}

test('the terminal background follows previews, Escape and quit', async () => {
	await using ui = await render_chooser(themes[0].name, 120);
	const { output } = terminal_colors(ui, '#123456');
	await cancel_preview(ui);
	ui.renderer.destroy();
	expect(output).toEqual([
		`\x1b]11;${themes[0].background}\x07`,
		`\x1b]11;${themes[1].background}\x07`,
		`\x1b]11;${themes[0].background}\x07`,
		'\x1b]11;#123456\x07',
	]);
});

test.each([null, '#123456'])(
	'no background write if the original colour is missing or arrives after reload (%s)',
	async (original) => {
		await using ui = await render_chooser(themes[0].name);
		const { output, close } = terminal_colors(ui, original);

		if (original) close();

		await cancel_preview(ui);
		expect(output).toEqual([]);
	},
);

test('Escape preserves an unavailable saved theme until its extension returns', async () => {
	await using ui = await render_chooser('Desk', 120);
	await cancel_preview(ui);
	expect(ui.settings.active_theme).toBe(themes[0]);
	expect(ui.writes).toEqual([]);
	ui.settings.add_themes([{ ...themes[0], name: 'Desk' }]);
	expect(ui.settings.theme).toBe('Desk');
});

test('j/k move one row, Shift+arrows jump five and wrap, and clicking a scrolled row saves it', async () => {
	await using ui = await render_chooser(themes[0].name, 56, 12);
	ui.settings.add_themes(
		Array.from({ length: 6 }, (_, i) => ({
			...themes[0],
			name: `Desk ${i}`,
		})),
	);

	const palettes = ui.settings.palettes;
	ui.keys.pressKey('F6');
	await ui.selected(palettes[0].name);
	ui.keys.pressKey('j');
	await ui.selected(palettes[1].name);
	ui.keys.pressArrow('down', { shift: true });
	await ui.selected(palettes[6].name);
	ui.keys.pressArrow('up', { shift: true });
	await ui.selected(palettes[1].name);
	ui.keys.pressKey('k');
	await ui.selected(palettes[0].name);
	ui.keys.pressArrow('up', { shift: true });
	await ui.selected(palettes.at(-1)!.name);
	ui.keys.pressArrow('down', { shift: true });
	await ui.selected(palettes[0].name);
	ui.keys.pressKey('k');
	const rows = (await ui.selected(palettes.at(-1)!.name)).split('\n');
	const name = palettes.at(-2)!.name;
	const row = rows.findIndex((line) => line.includes(name));
	await ui.mouse.click(rows[row].indexOf(name), row);
	await ui.closed();
	expect(ui.settings.theme).toBe(name);
	expect(ui.writes).toEqual([name]);
});
