import { string_width } from '@svarness/app/string-width';
import { set_link_root } from '@svarness/app/transcript/link-href';
import { MarkdownDocument } from '@svarness/markdown';
import { themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test } from 'vite-plus/test';
import MarkdownHost from '../directives/test-host.svelte';
import { render_transcript } from './test-transcript.ts';

const theme = themes[0];
const rgb = (hex: string) => RGBA.fromHex(hex).toInts();

async function render(
	source: string,
	height = 24,
	width = 60,
	palette = theme,
) {
	const ui = await testRender(MarkdownHost, {
		width,
		height,
		props: {
			node: MarkdownDocument.parse(source).root,
			theme: palette,
		},
	});

	onTestFinished(() => ui.dispose());
	await ui.renderOnce();

	return {
		ui,
		text: ui
			.captureCharFrame()
			.split('\n')
			.map((line) => line.trimEnd())
			.join('\n')
			.trimEnd(),
		spans: ui.captureSpans().lines.flatMap((line) => line.spans),
	};
}

test('inline styles follow the rendering policy and braces stay literal', async () => {
	const { text, spans } = await render(
		'a **b** _c_ __d__ *e* ~~f~~ `g` [h](https://x.y) {i}\n',
	);

	expect(text).toBe('a b c d e f g h (https://x.y) {i}');

	const attributes = (word: string) =>
		spans.find((s) => s.text.trim() === word)?.attributes;

	expect(attributes('b')).toBe(1);
	expect(attributes('c')).toBe(4);
	expect(attributes('d')).toBe(1);
	expect(attributes('e')).toBe(1);
	expect(attributes('f')).toBe(128);
	expect(attributes('h')).toBe(8);
	expect(
		spans.find((s) => s.text.trim() === 'g')?.fg.toInts(),
	).toEqual(rgb(theme.warning));
});

test('lists, quotes, rules, tables and code render as terminal blocks', async () => {
	const { text } = await render(
		[
			'- [x] done',
			'- [ ] todo',
			'',
			'3. three',
			'4. four',
			'',
			'> quoted',
			'',
			'---',
			'',
			'| Name | Qty |',
			'|:-----|----:|',
			'| kiwi | 12 |',
			'',
			'```ts',
			'let a = 1;',
			'```',
		].join('\n'),
		30,
	);

	expect(text).toBe(
		[
			'[x] done',
			'[ ] todo',
			'',
			'3. three',
			'4. four',
			'',
			'│ quoted',
			'',
			'─'.repeat(60),
			'',
			'┌──────┬─────┐',
			'│ Name │ Qty │',
			'├──────┼─────┤',
			'│ kiwi │  12 │',
			'└──────┴─────┘',
			'',
			'ts',
			'│ let a = 1;',
		].join('\n'),
	);
});

test('code keeps theme attributes', async () => {
	const { text, spans } = await render(
		'```ts\nconst ok = x => x !== 0; // note\n```',
		8,
		60,
		{
			...theme,
			styles: {
				keyword: { bold: true },
				comment: { italic: true },
			},
		},
	);

	expect(text).toContain('const ok = x => x !== 0; // note');
	expect(
		spans.find((s) => s.text.trim() === 'const')?.attributes,
	).toBe(1);
	expect(
		spans.find((s) => s.text.trim() === '// note')?.attributes,
	).toBe(4);
});

test('code is coloured from the theme; unknown languages stay plain', async () => {
	const { spans } = await render(
		'```ts\nconst a = "s";\n```\n\n```nonsense\nconst b = 1;\n```\n',
	);

	const color = (word: string) =>
		spans.find((s) => s.text.trim() === word)?.fg.toInts();

	expect(color('const')).toEqual(rgb(theme.syntax.keyword));
	expect(color('"s"')).toEqual(rgb(theme.syntax.string));

	const plain = spans.filter((s) => s.text.includes('const b = 1;'));

	expect(plain.map((s) => s.fg.toInts())).toEqual([rgb(theme.text)]);
});

test('an open code block colours the line being typed', async () => {
	const doc = new MarkdownDocument();
	doc.feed('```ts\nconst a = 1;\nconst b = "unfin');

	const ui = await testRender(MarkdownHost, {
		width: 60,
		height: 8,
		props: { node: doc.root, theme, streaming: true },
	});

	onTestFinished(() => ui.dispose());
	await ui.renderOnce();

	const spans = () => ui.captureSpans().lines.flatMap((l) => l.spans);

	const first = spans().find((s) => s.text.trim() === 'const');
	expect(first?.fg.toInts()).toEqual(rgb(theme.syntax.keyword));
	const last = spans().find((s) => s.text.includes('unfin'));
	expect(last?.fg.toInts()).toEqual(rgb(theme.syntax.string));
	doc.feed('ished";\n```\n');
	await ui.renderOnce();
	expect(
		spans()
			.find((s) => s.text.includes('unfinished'))
			?.fg.toInts(),
	).toEqual(rgb(theme.syntax.string));
});

test('plain and task list items start their text in the same column', async () => {
	const { text } = await render('- plain\n- [x] done\n- [ ] todo\n');

	expect(text).toBe(['•   plain', '[x] done', '[ ] todo'].join('\n'));
});

test('changing badge style redraws existing replies and tables', async () => {
	const text = [
		'Build :status[Passed](kind=success).',
		'',
		'| State | Action |',
		'|---|---|',
		'| :status[Busy](kind=warning) | Press :key[Esc] to stop the current command and return to the prompt |',
	].join('\n');

	await using ui = await render_transcript({
		width: 84,
		messages: [{ role: 'assistant', text }],
	});

	await ui.frame('Build Passed.');
	const keys = ui.mockInput;
	keys.pressKey('F2');
	await ui.frame('Settings');
	await keys.typeText('badge');
	await ui.frame('› Status badges');
	keys.pressArrow('right');
	keys.pressArrow('right');
	await ui.frame('Soft');
	keys.pressEscape();
	keys.pressEscape();
	await ui.gone('Settings');
	const frame = await ui.frame('Build  Passed .');

	const spans = ui.captureSpans().lines.flatMap((line) => line.spans);

	const badge = spans.find((span) => span.text === ' Busy ');
	expect(badge?.fg.toInts()).toEqual(rgb(theme.warning));
	expect(badge?.bg.toInts()).toEqual(rgb(theme.surface));

	const grid = frame
		.slice(frame.indexOf('┌'), frame.indexOf('┘') + 1)
		.split('\n')
		.map((line) => line.trim());

	expect(grid.length).toBeGreaterThanOrEqual(5);
	expect(new Set(grid.map((line) => string_width(line))).size).toBe(
		1,
	);
});

test.each([32, 100])(
	'inline badges and keys survive table layout at %i columns',
	async (width) => {
		const { text, spans } = await render(
			'| State | Action |\n|---|---|\n| :status[Busy](kind=warning) | Press :key[Esc] to stop the current command |',
			12,
			width,
		);

		expect(text).toContain('Busy');
		expect(
			spans.find((s) => s.text.trim() === 'Busy')?.bg.toInts(),
		).toEqual(rgb(theme.warning));
		expect(spans.find((s) => s.text === 'Esc')?.bg.toInts()).toEqual(
			rgb(theme.surface),
		);

		const widths = text.split('\n').map((line) => string_width(line));

		expect(new Set(widths).size).toBe(1);
		expect(widths[0]).toBeLessThanOrEqual(width);
	},
);

test('a table wider than the terminal shrinks its columns and wraps cells', async () => {
	const { text } = await render(
		[
			'| Name | Notes |',
			'|------|-------|',
			'| kiwi | a fruit that is green inside and brown outside |',
		].join('\n'),
		12,
		30,
	);

	const lines = text.split('\n');
	expect(lines.length).toBeGreaterThan(5);

	for (const line of lines)
		expect(string_width(line)).toBeLessThanOrEqual(26);
	expect(text).toContain('│ Name │');
	expect(text).toContain('green');
	expect(text).toContain('outside');
});

test('a shrunk table keeps the border model of a fitted one', async () => {
	const { text } = await render(
		[
			'| Name | Notes |',
			'|------|-------|',
			'| kiwi | a fruit that is green inside and brown outside |',
			'| plum | purple |',
		].join('\n'),
		16,
		30,
	);

	const lines = text.split('\n');
	expect(lines[0]).toMatch(/^┌─+┬─+┐$/);
	expect(lines.at(-1)).toMatch(/^└─+┴─+┘$/);
	expect(lines.filter((l) => /^├─+┼─+┤$/.test(l)).length).toBe(2);

	for (const line of lines.slice(1, -1))
		expect(line).toMatch(/^(│.*│|├─+┼─+┤)$/);
	expect(lines[1]).toContain('Name');
});

test('file links show only their text and open an absolute file URL', async () => {
	set_link_root('/work/project');

	const { ui, text, spans } = await render(
		'[README](README.md) and [site](https://x.y/a) and [doc](docs/a%20b.md#c)\n\n:file[local](path="a b.md") :file[other](path="../outside") :file[web](path="https://x.y")',
	);

	try {
		expect(text).toBe(
			'README and site (https://x.y/a) and doc\n\nlocal other web',
		);

		const underlined = spans
			.filter((s) => s.attributes & 8)
			.map((s) => s.text)
			.join('');

		expect(underlined).toContain('local');
		expect(underlined).toContain('other');
		expect(underlined).not.toContain('web');
	} finally {
		set_link_root('');
		await ui.dispose();
	}
});

const shrunk_table = [
	'| Aspect | How it works |',
	'|--------|--------------|',
	'| Wrapping | Long cell text wraps by word to the column width and never runs into the next column |',
	'| Styling | Use `code` and **bold** inside a cell and the styling stays on the wrapped lines |',
	'| Short | ok |',
].join('\n');

test('a shrunk table is one joined grid at 40 columns', async () => {
	const { text, spans } = await render(shrunk_table, 20, 40);

	expect(text).toBe(`┌──────────┬──────────────────────┐
│ Aspect   │ How it works         │
├──────────┼──────────────────────┤
│ Wrapping │ Long cell text wraps │
│          │ by word to the       │
│          │ column width and     │
│          │ never runs into the  │
│          │ next column          │
├──────────┼──────────────────────┤
│ Styling  │ Use code and bold    │
│          │ inside a cell and    │
│          │ the styling stays on │
│          │ the wrapped lines    │
├──────────┼──────────────────────┤
│ Short    │ ok                   │
└──────────┴──────────────────────┘`);

	const span = (word: string) =>
		spans.find((x) => x.text.trim() === word);

	expect(span('code')?.fg.toInts()).toEqual(rgb(theme.warning));
	expect(span('bold')?.attributes).toBe(1);
	expect(span('Aspect')?.attributes).toBe(1);
});

test('a shrunk table is one joined grid at 80 columns', async () => {
	const { text } = await render(shrunk_table, 20, 80);

	expect(text)
		.toBe(`┌──────────┬──────────────────────────────────────────────────────────────┐
│ Aspect   │ How it works                                                 │
├──────────┼──────────────────────────────────────────────────────────────┤
│ Wrapping │ Long cell text wraps by word to the column width and never   │
│          │ runs into the next column                                    │
├──────────┼──────────────────────────────────────────────────────────────┤
│ Styling  │ Use code and bold inside a cell and the styling stays on the │
│          │ wrapped lines                                                │
├──────────┼──────────────────────────────────────────────────────────────┤
│ Short    │ ok                                                           │
└──────────┴──────────────────────────────────────────────────────────────┘`);
});
