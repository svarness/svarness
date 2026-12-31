import { Conversation } from '@svarness/core';
import { expect, test, vi } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { live_extension_session } from '../test/extensions.ts';
import { click_on } from './test-transcript.ts';

const dock_width = (frame: string) =>
	frame.match(/╭─+ Review diff ─+╮/)?.[0].length;

const changes = Array.from({ length: 7 }, (_, i) => ({
	path: `file-${i + 1}.ts`,
	before: `old ${i + 1}\n`,
	after: `new ${i + 1}\n`,
	status: 'applied' as const,
}));

test.each([60, 140])(
	'review a reply without installed extensions at %i columns',
	async (width) => {
		const chat = new Conversation({
			model: {
				async reply({ on_event }) {
					on_event({ type: 'text', delta: 'Later reply' });
				},
			},
		});

		chat.restore([
			{
				role: 'assistant',
				text:
					'Edited seven files\n\n' +
					changes.map((_, i) => `::change(index=${i})`).join('\n\n'),
				changes,
			},
		]);
		const ui = await render_app(chat, { width, height: 32 });
		const keys = ui.mockInput;

		const frame = (text: string) =>
			ui.waitForFrame((s) => s.includes(text));

		await keys.typeText('draft');
		const badge = ' Review diff ';
		const rows = (await frame(badge)).split('\n');
		const y = rows.findIndex((row) => row.includes(badge));
		const x = rows[y].indexOf(badge);
		expect(rows[y - 2]).toContain('file-7.ts');
		expect(rows[y - 1].trim()).toBe('');

		const background = () =>
			ui
				.captureSpans()
				.lines[y].spans.find((s) => s.text === badge)!
				.bg.toInts();

		const pointer = vi.spyOn(ui.renderer, 'setMousePointer');
		const idle = background();
		await ui.mockMouse.moveTo(x, y);
		await ui.renderOnce();
		expect(background()).not.toEqual(idle);
		expect(pointer).toHaveBeenLastCalledWith('pointer');
		await ui.mockMouse.moveTo(0, 0);
		await ui.renderOnce();
		expect(background()).toEqual(idle);
		expect(pointer).toHaveBeenLastCalledWith('default');
		await ui.mockMouse.click(x, y);

		const first = await ui.waitForFrame(
			(s) => !!dock_width(s) && s.includes('1 of 7 • file-1.ts'),
		);

		expect(first).toContain('Reply snapshot');
		expect(first).toContain('- old 1');
		expect(first).toContain('+ new 1');
		keys.pressTab();
		await frame('2 of 7 • file-2.ts');
		keys.pressKey('s', { meta: true });
		await keys.typeText('!');
		expect(await frame('draft!')).toContain('2 of 7');
		keys.pressEnter();
		expect(await frame('Later reply')).toContain('+ new 2');
		keys.pressKey('s', { meta: true });
		keys.pressTab({ shift: true });
		await frame('1 of 7 • file-1.ts');
		keys.pressEscape();
		await ui.waitForFrame((s) => !s.includes('Reply snapshot'));
	},
);

test('both sides of a change are reachable in a six-row dock', async () => {
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([{ role: 'assistant', text: 'Edited', changes }]);
	const ui = await render_app(chat, { width: 80, height: 18 });
	await click_on(
		ui,
		await ui.waitForFrame((s) => s.includes('Review diff')),
		'Review diff',
	);
	await ui.waitForFrame((s) => !!dock_width(s));

	ui.mockInput.pressArrow('down');
	await ui.waitForFrame((s) => s.includes('- old 1'));
	ui.mockInput.pressArrow('down');
	await ui.waitForFrame((s) => s.includes('+ new 1'));
});

test('switching modes keeps the first visible diff line; switching files starts at the top', async () => {
	const chat = new Conversation({ model: { async reply() {} } });

	const after = Array.from(
		{ length: 100 },
		(_, i) => `updated row ${100 + i}\n`,
	).join('');

	chat.restore([
		{
			role: 'assistant',
			text: 'Edited',
			changes: [{ ...changes[0], after }, changes[1]],
		},
	]);
	const ui = await render_app(chat, { width: 160, height: 32 });
	const keys = ui.mockInput;
	await click_on(
		ui,
		await ui.waitForFrame((s) => s.includes('Review diff')),
		'Review diff',
	);
	await ui.waitForFrame(
		(s) => !!dock_width(s) && s.includes('updated row 100'),
	);
	keys.pressKey('\x1b[6~');
	const first = (s: string) => s.match(/updated row \d+/)?.[0];

	const scrolled = await ui.waitForFrame(
		(s) => !!first(s) && first(s) !== 'updated row 100',
	);

	for (const hint of ['Ctrl+P pin', 'Alt+S focus']) {
		keys.pressKey('p', { ctrl: true });

		const frame = await ui.waitForFrame(
			(s) => !!dock_width(s) && s.includes(hint),
		);

		expect(first(frame)).toBe(first(scrolled));
	}

	keys.pressKey('s', { meta: true });
	keys.pressTab();
	await ui.waitForFrame((s) => s.includes('+ new 2'));
	keys.pressTab({ shift: true });
	await ui.waitForFrame((s) => s.includes('updated row 100'));
});

test('unpin and repin the selected diff using the panel width, not widget width', async () => {
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{ role: 'assistant', text: 'Edited seven files', changes },
	]);
	const ui = await render_app(chat, { width: 200, height: 32 });
	const keys = ui.mockInput;

	const see = (text: string) =>
		ui.waitForFrame((s) => s.includes(text));

	keys.pressKey('F2');
	await see('Settings');
	await keys.typeText('panel width');
	expect(await see('› Panel width')).toContain('‹ 55% ›');
	keys.pressArrow('right');
	await see('‹ 60% ›');
	keys.pressEscape();
	keys.pressEscape();
	await click_on(
		ui,
		await ui.waitForFrame(
			(s) => !s.includes('Settings') && s.includes('Review diff'),
		),
		'Review diff',
	);
	await ui.waitForFrame(
		(s) => dock_width(s) === 120 && s.includes('Ctrl+P unpin'),
	);
	keys.pressTab();
	await see('2 of 7 • file-2.ts');
	keys.pressKey('p', { ctrl: true });
	await ui.waitForFrame(
		(s) =>
			dock_width(s) === 120 &&
			s.includes('Ctrl+P pin') &&
			s.includes('+ new 2'),
	);
	keys.pressKey('p', { ctrl: true });
	await ui.waitForFrame(
		(s) => dock_width(s) === 120 && s.includes('Alt+S focus'),
	);
	await keys.typeText('draft');
	expect(await see('draft')).toContain('+ new 2');
	keys.pressKey('s', { meta: true });
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Reply snapshot'));
});

test('the dock scales with the terminal and keeps long diff lines intact', async () => {
	const chat = new Conversation({ model: { async reply() {} } });

	const line =
		"import { TranscriptHistory } from './transcript/history.svelte.ts';";

	chat.restore([
		{
			role: 'assistant',
			text: 'Changed an import',
			changes: [{ ...changes[0], after: line + '\n' }],
		},
	]);
	const ui = await render_app(chat, { width: 200, height: 32 });
	await click_on(
		ui,
		await ui.waitForFrame((s) => s.includes('Review diff')),
		'Review diff',
	);

	const opened = await ui.waitForFrame(
		(s) => !!dock_width(s) && s.includes('Reply snapshot'),
	);

	expect(dock_width(opened)).toBe(110);
	expect(opened).toContain('+ ' + line);
	ui.resize(100, 32);
	await ui.waitForFrame((s) => dock_width(s) === 96);
	ui.resize(285, 32);
	const wide = await ui.waitForFrame((s) => dock_width(s) === 157);
	expect(wide).toContain('Changed an import');
	expect(wide).toContain('+ ' + line);
});

test('the built-in tool opens the latest matching snapshot, not the working tree', async () => {
	const { slot, chat, services, extensions } =
		await live_extension_session();

	chat.restore([
		{ role: 'assistant', text: 'First', changes },
		{ role: 'assistant', text: 'Latest', changes: [changes[0]] },
	]);

	const ui = await render_app(chat, {
		extensions,
		services,
		width: 125,
	});

	const tool = slot.found.tools.find(
		(t) => t.name === 'open_diff_review',
	)!;

	const signal = new AbortController().signal;
	expect(
		(await tool.run({ path: 'missing.ts' }, signal)).is_error,
	).toBe(true);
	expect(
		(await tool.run({ path: 'file-4.ts' }, signal)).is_error,
	).not.toBe(true);

	const frame = await ui.waitForFrame(
		(s) => !!dock_width(s) && s.includes('4 of 7 • file-4.ts'),
	);

	expect(dock_width(frame)).toBe(69);
});

test('quoted patches are labelled separately from recorded edits', async () => {
	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([
		{
			role: 'assistant',
			text: [
				'```diff',
				'--- a/one',
				'+++ b/one',
				'@@ -1 +1 @@',
				'-old',
				'+changed',
				'--- /dev/null',
				'+++ b/two',
				'@@ -0,0 +1 @@',
				'+created',
				'```',
			].join('\n'),
		},
	]);
	const ui = await render_app(chat, { width: 125, height: 32 });
	await click_on(
		ui,
		await ui.waitForFrame((s) => s.includes('Review diff')),
		'Review diff',
	);

	const first = await ui.waitForFrame(
		(s) => !!dock_width(s) && s.includes('1 of 2 • one'),
	);

	expect(first).toContain('Reply text • patch');
	ui.mockInput.pressTab();
	expect(
		await ui.waitForFrame((s) => s.includes('2 of 2 • two')),
	).toContain('+ created');
});
