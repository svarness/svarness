import { Settings } from '@svarness/app/settings/settings.svelte';
import { test_services } from '@svarness/app/test/services';
import { file_previews } from '@svarness/app/transcript/file-preview';
import { set_link_root } from '@svarness/app/transcript/link-href';
import { Conversation } from '@svarness/core';
import { create_workspace_tools } from '@svarness/local';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { frame_with } from '../test/frames.ts';
import { image_files, real_png } from '../test/image.ts';
import { click_on } from './test-transcript.ts';

async function previews(
	width: number,
	guide = '![Diagram](chart.png)',
) {
	const { dir, write } = image_files();
	mkdirSync(join(dir, 'docs'));
	write('docs/chart.png', real_png());
	write('docs/guide.md', guide);
	set_link_root(dir);
	onTestFinished(() => set_link_root(''));
	const tools = await create_workspace_tools(dir);
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{
			role: 'assistant',
			text: '[chart](docs/chart.png) [guide](docs/guide.md)',
		},
	]);
	const settings = new Settings();
	settings.reduce_motion = 'on';

	const ui = await render_app(chat, {
		width,
		cwd: dir,
		settings,
		services: test_services({
			workspace: dir,
			list_files: (path, signal) => tools.list_files(path, signal!),
			...file_previews(tools),
		}),
	});

	return { ui, settings };
}

test.each([48, 132])(
	'file links and @ previews display image files at %i columns',
	async (width) => {
		const { ui, settings } = await previews(width);
		await click_on(ui, await frame_with(ui, 'chart'), 'chart');
		const panel = await frame_with(ui, '▄▄');
		expect(panel).toContain('File preview');
		ui.mockInput.pressEscape();
		await ui.waitForFrame((frame) => !frame.includes('File preview'));
		await ui.mockInput.typeText('@chart');
		const picker = await frame_with(ui, '› chart.png');
		expect(picker).not.toContain('▄▄');
		ui.mockInput.pressKey('g', { ctrl: true });
		await frame_with(ui, '▄▄');
		settings.images_files = 'off';
		await frame_with(ui, '[image: docs/chart.png]');
	},
);

test.each([60, 200])(
	'pin and unpin a file without losing source mode or the draft at %i columns',
	async (width) => {
		const { ui, settings } = await previews(width);
		settings.panel_width = '40';
		const keys = ui.mockInput;
		await keys.typeText('draft');
		await click_on(ui, await frame_with(ui, 'guide'), 'guide');
		const overlay = await frame_with(ui, 'Ctrl+P pin');
		expect(overlay.match(/╭─+ File preview ─+╮/)?.[0]).toHaveLength(
			width === 200 ? 80 : 60,
		);
		keys.pressTab();
		await frame_with(ui, '![Diagram](chart.png)');
		await click_on(
			ui,
			await frame_with(ui, 'Ctrl+P pin'),
			'Ctrl+P pin',
		);
		await frame_with(ui, 'Alt+S focus');
		await keys.typeText('!');
		const pinned = await frame_with(ui, 'draft!');
		expect(pinned).toContain('![Diagram](chart.png)');
		expect(pinned.match(/╭─+ File preview ─+╮/)?.[0]).toHaveLength(
			width === 200 ? 80 : 58,
		);
		keys.pressKey('s', { meta: true });
		await frame_with(ui, 'Ctrl+P unpin');
		keys.pressKey('p', { ctrl: true });
		await frame_with(ui, 'Ctrl+P pin');
		await frame_with(ui, '![Diagram](chart.png)');
		keys.pressEscape();

		const closed = await ui.waitForFrame(
			(s) => !s.includes('File preview'),
		);

		expect(closed).toContain('draft!');
	},
);

test('a scrolled file keeps its place when pinned and unpinned', async () => {
	const { ui } = await previews(
		160,
		Array.from(
			{ length: 100 },
			(_, i) => `source row ${100 + i} ${'x'.repeat(68)}`,
		).join('\n'),
	);

	const keys = ui.mockInput;
	await click_on(ui, await frame_with(ui, 'guide'), 'guide');
	await frame_with(ui, 'Tab source');
	keys.pressTab();
	await frame_with(ui, 'source row 100');
	keys.pressKey('\x1b[6~');
	const first = (s: string) => s.match(/source row \d+/)?.[0];

	const scrolled = await ui.waitForFrame(
		(s) => !!first(s) && first(s) !== 'source row 100',
	);

	keys.pressKey('p', { ctrl: true });
	expect(first(await frame_with(ui, 'Alt+S focus'))).toBe(
		first(scrolled),
	);
	keys.pressKey('s', { meta: true });
	keys.pressKey('p', { ctrl: true });
	expect(first(await frame_with(ui, 'Ctrl+P pin'))).toBe(
		first(scrolled),
	);
});

test('Markdown previews resolve images beside the file and keep Tab source', async () => {
	const { ui, settings } = await previews(120);
	await click_on(ui, await frame_with(ui, 'guide'), 'guide');
	await frame_with(ui, '▄▄');
	settings.images_files = 'off';
	await frame_with(ui, '[image: Diagram]');
	ui.mockInput.pressTab();
	await frame_with(ui, '![Diagram](chart.png)');
});
