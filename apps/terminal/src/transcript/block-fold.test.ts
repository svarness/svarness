import type { ChatMessage } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { click_on, render_transcript } from './test-transcript.ts';

const code = (info: string, lines: number) =>
	[
		'```' + info,
		...Array.from({ length: lines }, (_, i) => `+ ${info} ${i}`),
		'```',
	].join('\n');

const table = (rows: number) =>
	[
		'| Name | Size |',
		'| --- | --- |',
		...Array.from({ length: rows }, (_, i) => `| row${i} | ${i} |`),
	].join('\n');

const reply = (...blocks: string[]): ChatMessage[] => [
	{ role: 'assistant', text: [...blocks, 'The end.'].join('\n\n') },
];

test('long code and tables start open and fold from the heading or body', async () => {
	await using ui = await render_transcript({
		width: 84,
		height: 80,
		messages: reply(code('diff', 21), table(21)),
	});

	const open = await ui.frame('The end.');
	expect(open).toContain('⌄ diff • 21 lines');
	expect(open).toContain('⌄ Table • 21 rows');
	expect(open).toContain('+ diff 20');
	expect(open).toContain('row20');

	// Ctrl+T opens history. It never hides part of an answer.
	ui.ctrl('t');
	ui.ctrl('t');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('+ diff 20');

	await click_on(ui, open, '+ diff 5');
	const folded = await ui.gone('+ diff 0');
	expect(folded).toContain('› diff • 21 lines');
	expect(folded).toContain('row20');

	await click_on(ui, folded, 'Table • 21 rows');
	await click_on(ui, await ui.gone('row0'), 'diff • 21 lines');
	await ui.frame('+ diff 20');
});

test('dragging in a long block selects text, and a link in it only opens', async () => {
	const linked = table(21).replace(
		'| row3 |',
		'| <https://a.test> |',
	);

	await using ui = await render_transcript({
		width: 110,
		height: 80,
		messages: reply(code('ts', 21), linked),
	});

	const frame = await ui.frame('The end.');
	const rows = frame.split('\n');
	const y = rows.findIndex((line) => line.includes('+ ts 5'));
	const x = rows[y].indexOf('+ ts 5');
	let copied = '';
	ui.renderer.copyToClipboardOSC52 = (text) => {
		copied = text;

		return true;
	};

	await ui.mockMouse.drag(x, y, x + 5, y);
	await expect.poll(() => copied).toContain('+ ts');
	await click_on(ui, frame, 'https://a.test');
	await ui.renderOnce();
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toMatch(/⌄ ts.*⌄ Table/s);
});

test('short code, short tables and your own messages have no fold', async () => {
	await using ui = await render_transcript({
		width: 110,
		height: 90,
		messages: [
			{ role: 'user', text: code('mine', 10) },
			...reply(code('ts', 20), table(20)),
		],
	});

	const frame = await ui.frame('The end.');
	expect(frame).toContain('row19');
	expect(frame).not.toMatch(/[⌄›]/);
});

test('Ctrl+T sets every row that follows it, including one clicked open', async () => {
	await using ui = await render_transcript({
		width: 110,
		messages: [
			{
				role: 'user',
				text: 'go',
				commands: [
					{
						command: 'pwd',
						cwd: '/w',
						status: 'done',
						exit_code: 0,
						output: '',
					},
				],
			},
			...reply(),
		],
	});

	const closed = await ui.frame('1 command run');
	expect(closed).not.toContain('pwd');
	await click_on(ui, closed, '1 command run');
	await ui.frame('pwd');
	ui.ctrl('t');
	await ui.renderOnce();
	expect(ui.captureCharFrame()).toContain('pwd');
	ui.ctrl('t');
	await ui.gone('pwd');
});

test('activity rows sit together, and what opens has a line and folds from its body', async () => {
	await using ui = await render_transcript({
		width: 80,
		messages: [
			{
				role: 'assistant',
				text: '::command(index=0)\n\n::command(index=1)\n\nAll done.',
				reads: [{ at: 0, path: 'a.ts', failed: false }],
				thinking: { text: 'Plan first.', started_at: 0, ms: 1000 },
				commands: ['ls', 'pwd'].map((command) => ({
					command,
					cwd: '/w',
					status: 'done',
					exit_code: 0,
					output: '',
				})),
			},
		],
	});

	await ui.frame('All done.');
	ui.ctrl('t');
	const open = await ui.frame('Plan first.');
	const rows = open.split('\n').map((row) => row.trim());

	const top = rows.findIndex((row) =>
		row.startsWith('⌄ Thought for'),
	);

	expect(rows.slice(top, top + 7)).toEqual([
		'⌄ Thought for 1s',
		'│ Plan first.',
		'Read a.ts',
		'› Ran $ ls  exit 0',
		'› Ran $ pwd  exit 0',
		'',
		'All done.',
	]);

	await click_on(ui, open, 'Plan first.');
	await ui.frame('› Thought for');
});
