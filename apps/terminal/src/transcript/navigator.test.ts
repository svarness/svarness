import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { expect, test } from 'vite-plus/test';
import { render_app } from '../test/app.ts';

async function mount(width: number, turns = 4) {
	const settings = new Settings();
	settings.set('scroll', 'navigator');
	const chat = new Conversation({ model: { async reply() {} } });

	for (let i = 1; i <= turns; i++) {
		chat.messages.push(
			{ role: 'user', text: `Question ${i}` },
			{
				role: 'assistant',
				text: Array.from(
					{ length: 24 },
					(_, j) => `- Answer ${i} line ${j}`,
				).join('\n'),
			},
		);
	}

	const ui = await render_app(chat, { width, settings });
	const frame = await ui.waitForFrame((s) => s.includes('━'));

	const lines = frame.split('\n');
	const x = lines.find((line) => line.includes('━'))!.indexOf('━');
	const y = lines.findIndex((line) => line[x] === '─');

	return { ui, chat, settings, lines, x, y };
}

test('navigator previews, jumps and returns', async () => {
	const { ui, chat, x, y } = await mount(84);
	chat.messages[1].changes = [
		{
			path: 'src/example.ts',
			before: null,
			after: 'export {};',
			status: 'applied',
		},
	];
	expect(y).toBeGreaterThan(0);
	await ui.mockMouse.moveTo(x, y);

	const preview = await ui.waitForFrame((s) =>
		s.includes('Turn 1/4'),
	);

	expect(preview).toMatch(/╭[^\n]*Turn 1\/4 • Edited[^\n]*╮/);
	expect(preview).toMatch(/│ Question 1 +│/);
	expect(preview).toMatch(/╰─+╯/);
	expect(preview).toContain('Edited');
	expect(preview).toContain('src/example.ts');
	await ui.mockMouse.click(x, y);
	await ui.waitForFrame(
		(s) => s.includes('Answer 1 line 0') && !s.includes('Turn 1/4'),
	);
	ui.mockInput.pressKey('\x1b[1;3B');
	await ui.waitForFrame((s) => s.includes('Answer 2 line 0'));
	ui.mockInput.pressKey('\x1b[1;3A');
	await ui.waitForFrame((s) => s.includes('Answer 1 line 0'));
	ui.mockInput.pressKey('j', { meta: true });
	await ui.waitForFrame(
		(s) => s.includes('Answer 4 line 23') && !s.includes('Ctrl+End'),
	);
});

test('quick turn jumps glide and count from the picked turn', async () => {
	const { ui, settings } = await mount(72, 8);

	const line = (frame: string) => {
		const [, turn, row] = /Answer (\d) line (\d+)/.exec(frame) ?? [];

		return Number(turn) * 100 + Number(row);
	};

	const up = () => ui.mockInput.pressKey('\x1b[1;3A');
	up();
	up();
	up();
	const seen = new Set<number>();

	const picked = await ui.waitForFrame((s) => {
		seen.add(line(s));

		return s.includes('Question 5');
	});

	expect(line(picked)).toBe(500);
	expect(seen.size).toBeGreaterThan(3);

	settings.set('reduce_motion', 'on');
	up();
	await ui.renderOnce();
	expect(line(ui.captureCharFrame())).toBe(400);
});

test('long transcripts let the wheel pick a prompt inside a marker', async () => {
	const { ui, chat, lines, x, y } = await mount(72, 20);
	chat.messages[3].commands = [
		{
			command: 'pnpm test',
			cwd: '/repo',
			status: 'done',
			exit_code: 1,
			output: '',
			started_at: 100,
			ended_at: 1600,
		},
	];
	await ui.renderOnce();
	expect(lines.filter((line) => line[x] === '─')).toHaveLength(8);
	await ui.mockMouse.moveTo(x, y);

	const preview = await ui.waitForFrame((s) =>
		s.includes('Turn 2/20'),
	);

	expect(preview).toContain('Command failed • 1.5s');
	expect(preview).toContain('Wheel: turns 1–2');
	await ui.mockMouse.scroll(x, y, 'up');
	await ui.waitForFrame((s) => s.includes('Turn 1/20'));
	await ui.mockMouse.click(x, y);
	await ui.waitForFrame((s) => s.includes('Answer 1 line 0'));
});

test('reading a previous answer while output streams marks new output without following it', async () => {
	const { ui, chat, x, settings } = await mount(54);
	settings.set('reduce_motion', 'on');
	ui.mockInput.pressKey('\x1b[5~');

	const up = await ui.waitForFrame((s) => s.includes('Ctrl+End'));

	const spot = up.match(/Answer \d line \d+/)![0];
	ui.mockInput.pressKey('\x1b[1;3A');
	await ui.waitForFrame((s) => s.includes('Answer 2 line 0'));
	chat.phase = 'replying';
	chat.messages.at(-1)!.text += '\n\nMore output';

	const live = await ui.waitForFrame((s) =>
		s.split('\n').some((line) => line[x] === '●'),
	);

	expect(live).toContain('Answer 2 line 0');
	chat.phase = 'idle';

	const unread = await ui.waitForFrame((s) =>
		s.split('\n').some((line) => line[x] === '↓'),
	);

	expect(unread).toContain('Answer 2 line 0');
	ui.mockInput.pressKey('j', { meta: true });
	await ui.waitForFrame(
		(s) => /Answer \d line \d+/.exec(s)?.[0] === spot,
	);
	await ui.renderOnce();
	await ui.renderOnce();
	expect(/Answer \d line \d+/.exec(ui.captureCharFrame())?.[0]).toBe(
		spot,
	);
	ui.mockInput.pressKey('\x1b[1;5F');
	await ui.waitForFrame(
		(s) => s.includes('More output') && !s.includes('↓'),
	);
});

test('switching modes keeps the transcript scrollable', async () => {
	const { ui, settings } = await mount(54);
	settings.set('scroll', 'off');
	const off = await ui.waitForFrame((s) => !s.includes('━'));
	expect(off).not.toContain('█');
	ui.mockInput.pressKey('\x1b[1;5H');
	await ui.waitForFrame((s) => s.includes('Question 1'));
	settings.set('scroll', 'on');
	await ui.waitForFrame((s) => s.includes('█'));
	settings.set('scroll', 'navigator');
	await ui.waitForFrame(
		(s) => s.includes('━') && s.includes('Question 1'),
	);
});
