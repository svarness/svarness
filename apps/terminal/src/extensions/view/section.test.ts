import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import type { ViewContext } from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import { render_app } from '../../test/app.ts';
import { offline_extensions } from '../index.ts';

async function sections(width: number, initial = false) {
	const extensions = offline_extensions();
	const settings = new Settings();

	const ui = await render_app(
		new Conversation({ model: { async reply() {} } }),
		{
			width,
			extensions,
			settings,
		},
	);

	const { view } = extensions.user.context(undefined, 'test').ui;
	let open = initial;
	let context!: ViewContext;
	let last = 'Last line';

	const toggle = vi.fn((value: boolean) => {
		open = value;
	});

	const pick = vi.fn();

	const done = view!({
		title: 'Browser',
		mount(ctx) {
			context = ctx;
			ctx.focus('files');
		},
		render: () => ({
			type: 'column',
			children: [
				{ type: 'button', label: 'Before', on_press: vi.fn() },
				{
					type: 'section',
					id: 'files',
					label: 'Files',
					open,
					on_toggle: toggle,
					children: [
						{
							type: 'button',
							id: 'read',
							label: 'Read',
							on_press: pick,
						},
						{
							type: 'text',
							content:
								'One\nTwo\nThree\nFour\nFive\nSix\nSeven\nEight\n' +
								last,
						},
					],
				},
				{ type: 'button', label: 'After', on_press: vi.fn() },
			],
		}),
	});

	const frame = (text: string) =>
		ui.waitForFrame((s) => s.includes(text));

	await frame('Files');

	return {
		ui,
		settings,
		context,
		toggle,
		pick,
		frame,
		done,
		keys: ui.mockInput,
		update: (value: boolean) => {
			open = value;
			last = 'Updated';
			context.refresh();
		},
	};
}

test('clicking section text keeps the focused button visible', async () => {
	const { ui, frame, keys, done, toggle, pick, context, settings } =
		await sections(84, true);

	settings.set('reduce_motion', 'on');
	const rows = (await frame('Last line')).split('\n');
	const y = rows.findIndex((row) => row.includes('Last line'));
	await ui.mockMouse.click(rows[y].indexOf('Last line'), y);
	keys.pressTab();
	await ui.renderOnce();
	expect(toggle).not.toHaveBeenCalled();
	expect(context.focused).toBe('read');
	expect(ui.captureCharFrame()).toContain('› Read');
	keys.pressEnter();
	expect(pick).toHaveBeenCalledOnce();
	keys.pressEscape();
	await done;
});

test('double-clicking a section heading toggles it without selecting its text', async () => {
	const { ui, frame, keys, done, toggle } = await sections(52);
	const rows = (await frame('› Files')).split('\n');
	const y = rows.findIndex((row) => row.includes('Files'));
	await ui.mockMouse.doubleClick(rows[y].indexOf('Files'), y);
	expect(ui.renderer.hasSelection).toBe(false);
	expect(toggle.mock.calls).toEqual([[true], [false]]);
	keys.pressEscape();
	await done;
});

test('section headers animate both ways and skip closing controls', async () => {
	const { ui, frame, keys, done, toggle, pick } = await sections(84);

	const closed = await frame('› Files');
	expect(closed).not.toContain('Read');
	const rows = closed.split('\n');
	const y = rows.findIndex((row) => row.includes('Files'));
	expect(rows[y]).toMatch(/^│› › Files/);
	await ui.mockMouse.click(rows[y].indexOf('Files'), y);
	const opening = await frame('⌄ Files');
	expect(opening.split('\n')[y]).toMatch(/^│› ⌄ Files/);
	expect(opening).toContain('Read');
	expect(opening).not.toContain('Last line');
	await frame('Last line');
	keys.pressKey(' ');
	const closing = await frame('› Files');
	expect(closing).toContain('Read');
	expect(closing).not.toContain('Last line');
	const child = closing.split('\n')[y + 1];
	await ui.mockMouse.click(child.indexOf('Read'), y + 1);
	keys.pressTab();
	await frame('› After');
	expect(toggle.mock.calls).toEqual([[true], [false]]);
	expect(pick).not.toHaveBeenCalled();
	await ui.waitForFrame((s) => !s.includes('Read'));
	keys.pressEscape();
	await done;
});

test('initial and live content render immediately, collapsing restores focus, and Reduce motion settles a moving section', async () => {
	const { ui, settings, context, update, frame, keys, done, pick } =
		await sections(52, true);

	expect(ui.captureCharFrame()).toContain('Last line');
	update(true);
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('Updated');
	keys.pressTab();
	await frame('› Read');
	keys.pressEnter();
	expect(pick).toHaveBeenCalledOnce();
	update(false);
	expect(context.focused).toBe('files');
	await ui.waitForFrame(
		(s) => s.includes('› Files') && !s.includes('Read'),
	);
	keys.pressEnter();
	expect(await frame('Read')).not.toContain('Updated');
	settings.set('reduce_motion', 'on');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('Updated');
	keys.pressEnter();
	expect(await frame('› Files')).not.toContain('Read');
	keys.pressEnter();
	expect(await frame('⌄ Files')).toContain('Updated');
	keys.pressEscape();
	await done;
});
