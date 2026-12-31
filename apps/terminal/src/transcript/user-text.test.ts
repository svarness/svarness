import { Settings } from '@svarness/app/settings/settings.svelte';
import { Conversation } from '@svarness/core';
import { markup_colors } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, test } from 'vite-plus/test';
import { render_app } from '../test/app.ts';

async function frame_of(
	text: string,
	width: number,
	height = 40,
	until = (s: string) => s.includes('end'),
	act?: (
		ui: Awaited<ReturnType<typeof testRender>>,
		first: string,
	) => Promise<void>,
	capped = false,
) {
	const chat = new Conversation({ model: { async reply() {} } });

	const settings = new Settings();

	if (!capped) settings.diff_lines = '0';

	chat.restore([{ role: 'user', text: text + '\nend' }]);

	const ui = await render_app(chat, { width, height, settings });
	const first = await ui.waitForFrame(until);

	await act?.(ui, first);

	return first;
}

const directives = [
	'::command(id=1)',
	'::widget(id=1)',
	'::change(index=0)',
	'::view(index=0)',
	':::callout(kind=warning)',
	'*body*',
	':::',
	':file[open](path="a b.ts") :key[Ctrl+G]',
	':status[Done](kind=success)',
	'import x from "y"',
	'{#if a}hi{/if} <b>x</b>',
];

test('directives stay visible and inert', async () => {
	const frame = await frame_of(directives.join('\n'), 80);

	for (const line of directives) expect(frame).toContain(line);
	expect(frame).not.toContain('⚠');
	expect(frame).not.toContain('Warning');
});

test('user Markdown renders and wraps tables', async () => {
	const frame = await frame_of(
		[
			'# Review',
			'',
			'---',
			'',
			'*Read* [docs](https://example.org)',
			'',
			'- [x] done',
			'- [ ] _todo_',
			'',
			'3. three',
			'4. four',
			'',
			'> quoted',
			'',
			'| Name | Description |',
			'| --- | --- |',
			'| kiwi | a small fruit with a fuzzy brown exterior |',
		].join('\n'),
		50,
	);

	expect(frame).toContain('│ Review');
	expect(frame).toMatch(/│ ─{30,} *$/m);
	expect(frame).toContain('Read docs (https://example.org)');
	expect(frame).toContain('[x] done');
	expect(frame).toContain('[ ] todo');
	expect(frame).toContain('3. three');
	expect(frame).toContain('4. four');
	expect(frame).toContain('│ quoted');
	expect(frame).toContain('│ kiwi │ a small');
	expect(frame).toContain('exterior');
	expect(frame).toMatch(/└─+┴─+┘/);
});

test('only prose mentions are highlighted, and the model receives the exact Markdown', async () => {
	const source =
		'# *Review*\n- @foo.ts and `@inline.ts`\n\n```text\n@fenced.ts\n```\n::widget(id=1)';

	let input: string | undefined;

	const chat = new Conversation({
		model: {
			async reply({ messages }) {
				input = messages.find((m) => m.role === 'user')?.text;
			},
		},
	});

	const settings = new Settings();

	const ui = await render_app(chat, {
		width: 80,
		height: 32,
		settings,
	});

	await chat.send(source);

	const frame = await ui.waitForFrame((s) =>
		s.includes('::widget(id=1)'),
	);

	expect(input).toBe(source);
	expect(frame).toContain('• @foo.ts and @inline.ts');
	expect(frame).toContain('@fenced.ts');

	const spans = ui.captureSpans().lines.flatMap((line) => line.spans);

	const span = (word: string) =>
		spans.find((s) => s.text.includes(word));

	const theme = settings.active_theme;

	expect(span(' and ')?.fg.toInts()).toEqual(
		RGBA.fromHex(theme.user).toInts(),
	);
	expect(span('@foo.ts')?.attributes).toBe(1);
	expect(span('@foo.ts')?.fg.toInts()).toEqual(
		RGBA.fromHex(theme.accent).toInts(),
	);
	expect(span('@inline.ts')?.fg.toInts()).toEqual(
		RGBA.fromHex(markup_colors(theme).code).toInts(),
	);
	expect(span('@fenced.ts')?.attributes).toBe(0);
});

test('fences and inline code are code; a fence keeps its language', async () => {
	const frame = await frame_of(
		'run `pnpm test` *now*\n```ts\nlet x = 1;\n```\n~~~\nplain\n~~~',
		80,
	);

	expect(frame).toContain('run pnpm test now');
	expect(frame).toContain('ts');
	expect(frame).toContain('let x = 1;');
	expect(frame).toContain('~~~');
	expect(frame).not.toContain('```');
});

test('a long message shows its first lines, and the line that counts the rest opens and closes it', async () => {
	const text = Array.from({ length: 30 }, (_, i) => `row ${i}`).join(
		'\n',
	);

	const wait = (s: string) => s.includes('more lines');

	const closed = await frame_of(
		text,
		80,
		60,
		wait,
		async (ui, first) => {
			const lines = first.split('\n');
			const at = lines.findIndex((l) => l.includes('more lines'));
			const x = lines[at].indexOf('›');

			await ui.mockMouse.click(x, at);

			const opening = await ui.waitForFrame((s) =>
				s.includes('row 12'),
			);

			expect(opening).toContain('⌄ 19 more lines');
			expect(opening).not.toContain('row 29');
			const open = await ui.waitForFrame((s) => s.includes('end'));
			expect(open).toContain('row 29');

			await ui.mockMouse.click(x, at);

			const closing = await ui.waitForFrame(
				(s) => !s.includes('end'),
			);

			expect(closing).toContain('› 19 more lines');
			expect(closing).toContain('row 12');

			const shut = await ui.waitForFrame(
				(s) => !s.includes('row 12'),
			);

			expect(shut).not.toContain('row 29');
		},
		true,
	);

	expect(closed).toContain('row 11');
	expect(closed).not.toContain('row 12');
	expect(closed).toContain('› 19 more lines');
});

test('a blank line at the end of a fence is kept, and a lone carriage return is a mark', async () => {
	const frame = await frame_of('```\nfirst\n\n```\nafter\na\rb', 80);
	const lines = frame.split('\n').map((l) => l.trimEnd());
	const first = lines.findIndex((l) => l.includes('first'));

	expect(lines[first + 1].trim()).toBe('│ │');
	expect(lines.findIndex((l) => l.includes('after'))).toBe(first + 3);
	expect(frame).toContain('a␍b');
	expect(frame).not.toContain('\r');
});

test('Ctrl+T opens and closes the fold of every long message, and a click flips one', async () => {
	const rows = (name: string) =>
		Array.from({ length: 20 }, (_, i) => `${name}${i}`).join('\n');

	const chat = new Conversation({ model: { async reply() {} } });

	chat.restore([
		{ role: 'user', text: rows('aa') },
		{ role: 'assistant', text: 'between' },
		{ role: 'user', text: rows('bb') },
	]);

	const ui = await render_app(chat, {
		width: 80,
		height: 80,
		settings: new Settings(),
	});

	const closed = await ui.waitForFrame((s) => s.includes('bb11'));

	expect(closed).not.toContain('aa12');
	expect(closed).not.toContain('bb12');
	expect(closed.match(/› 8 more lines/g)).toHaveLength(2);

	ui.mockInput.pressKey('t', { ctrl: true });

	const open = await ui.waitForFrame((s) => s.includes('bb19'));

	expect(open).toContain('aa19');
	expect(open.match(/⌄ 8 more lines/g)).toHaveLength(2);

	ui.mockInput.pressKey('t', { ctrl: true });
	await ui.waitForFrame((s) => !s.includes('bb19'));

	const lines = closed.split('\n');
	const at = lines.findIndex((l) => l.includes('more lines'));

	await ui.mockMouse.click(lines[at].indexOf('›'), at);

	const one = await ui.waitForFrame((s) => s.includes('aa19'));

	expect(one).not.toContain('bb19');
	expect(one.match(/› 8 more lines/g)).toHaveLength(1);
});

test('a message within the cap has no line that opens it', async () => {
	const frame = await frame_of('a\nb\nc', 80);

	expect(frame).not.toContain('more line');
});
