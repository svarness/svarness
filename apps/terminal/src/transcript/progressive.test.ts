import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from './test-transcript.ts';

test('the latest jump wins while earlier rows are mounting', async () => {
	await using ui = await render_transcript({
		messages: fixture(22),
		width: 84,
		height: 26,
	});

	await ui.frame('Row 21 part 7');
	ui.ctrl('HOME');
	ui.ctrl('END');

	for (let i = 0; i < 16; i++) await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('Row 21 part 7');
});

test('short turns fill a tall screen and follow a live reply', async () => {
	const messages = fixture(26);

	for (let i = 1; i < messages.length; i += 2)
		messages[i].text = 'ok';

	await using ui = await render_transcript({
		messages,
		width: 120,
		height: 60,
	});

	const frame = await ui.frame('Turn 19 start');
	expect(frame).toContain('Turn 25 start');
	ui.chat.phase = 'replying';
	ui.chat.messages.at(-1)!.text += ' live output';
	await ui.frame('live output');
});

function fixture(turns: number, prefix = 'Turn') {
	const rows: ChatMessage[] = [];

	for (let i = 0; i < turns; i++)
		rows.push(
			{ role: 'user', text: `${prefix} ${i} start` },
			{
				role: 'assistant',
				text: Array.from(
					{ length: 7 + (i % 5) },
					(_, j) => `- Row ${i} part ${j}`,
				).join('\n'),
			},
		);

	return rows;
}

test.each([48, 120])(
	'progressive transcript keeps all rows reachable at %i',
	async (width) => {
		await using ui = await render_transcript({
			messages: fixture(24),
			width,
			height: 28,
		});

		ui.settings.set('reduce_motion', 'on');
		const first = await ui.frame('Row 23 part 9');
		expect(first).not.toContain('Turn 0 start');
		expect(ui.chat.messages).toHaveLength(48);
		const seen = new Set<number>();

		for (let page = 0; page < 45; page++) {
			const frame = ui.captureCharFrame();

			for (const m of frame.matchAll(/Turn (\d+) start/g))
				seen.add(Number(m[1]));

			if (frame.includes('Turn 0 start')) break;
			ui.mockInput.pressKey('\x1b[5~');
			await ui.renderOnce();
			await ui.renderOnce();
			await ui.renderOnce();
		}

		expect([...seen].sort((a, b) => a - b)).toEqual(
			Array.from({ length: 24 }, (_, i) => i),
		);
		ui.chat.messages.push({ role: 'assistant', text: 'Live tail' });
		await ui.renderOnce();
		expect(ui.captureCharFrame()).toContain('Turn 0 start');
		ui.resize(width === 48 ? 120 : 48, 30);
		await ui.renderOnce();
		expect(ui.captureCharFrame()).toContain('Turn 0 start');
		ui.ctrl('END');
		await ui.frame('Live tail');
		ui.chat.restore(fixture(18, 'Other'));
		await ui.frame('Row 17 part 8');
		ui.ctrl('HOME');
		await ui.frame('Other 0 start');
		ui.ctrl('END');
		await ui.frame('Row 17 part 8');
	},
	20000,
);

test('wheel crosses an older chunk without skipping or duplicating lines', async () => {
	await using ui = await render_transcript({
		messages: fixture(11),
		width: 84,
		height: 25,
	});

	ui.settings.set('reduce_motion', 'on');
	await ui.frame('Row 10 part 6');

	const rows = () =>
		ui
			.captureCharFrame()
			.split('\n')
			.filter((l) => l.includes('Row '))
			.map((l) => l.match(/Row \d+ part \d+/)?.[0]);

	const seen = new Set(rows());

	for (let i = 0; i < 220; i++) {
		if (ui.captureCharFrame().includes('Turn 0 start')) break;
		const before = rows();
		await ui.mockMouse.scroll(9, 6, 'up');
		await ui.renderOnce();
		await ui.renderOnce();
		const after = rows();
		expect(after.some((r) => before.includes(r))).toBe(true);

		for (const r of after) seen.add(r);
	}

	expect(ui.captureCharFrame()).toContain('Turn 0 start');
	expect(seen.size).toBe(97);
}, 20000);

test('folds survive loading older turns', async () => {
	const messages = fixture(19);
	messages.at(-1)!.text = [
		'```diff',
		...Array.from({ length: 21 }, (_, i) => `+ diff ${i}`),
		'```',
		'The end.',
	].join('\n');

	await using ui = await render_transcript({
		messages,
		width: 90,
		height: 50,
	});

	ui.settings.set('reduce_motion', 'on');
	await click_on(ui, await ui.frame('+ diff 20'), '+ diff 20');
	await ui.gone('+ diff 20');
	ui.ctrl('HOME');
	await ui.frame('Turn 0 start');
	ui.ctrl('END');
	expect(await ui.frame('The end.')).toContain('› diff • 21 lines');
}, 20000);
