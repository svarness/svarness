import { markup_colors, themes } from '@svarness/presentation';
import { testRender } from 'opentui-svelte';
import { RGBA, type TextareaRenderable } from 'opentui-svelte/core';
import { fromStore, writable } from 'svelte/store';
import { expect, onTestFinished, test } from 'vite-plus/test';
import ComposerField from './composer-field.svelte';

const theme = themes[0];

test('editable Markdown and code keep the source and syntax colours', async () => {
	const source = [
		'# Review',
		'- 犬 `inline` *bold*',
		'```ts',
		'const n = "hello";',
		'/* first',
		'second */',
		'```',
	].join('\n');

	let input!: TextareaRenderable;
	const palette = fromStore(writable(theme));

	const ui = await testRender(ComposerField, {
		width: 60,
		height: 32,
		props: {
			get theme() {
				return palette.current;
			},
			placeholder: 'Ask',
			focused: true,
			expanded: true,
			label: () => '',
			onchange() {},
			onready(field: TextareaRenderable) {
				input = field;
			},
			onsubmit() {},
		},
	});

	onTestFinished(async () => ui.dispose());
	await ui.renderOnce();
	input.insertText(source);
	await ui.renderOnce();
	const frame = ui.captureCharFrame();

	for (const line of source.split('\n'))
		expect(frame).toContain(line);
	expect(input.plainText).toBe(source);
	expect(input.logicalCursor).toMatchObject({ row: 6, col: 3 });

	const color = (word: string) =>
		ui
			.captureSpans()
			.lines.flatMap((line) => line.spans)
			.find((span) => span.text.includes(word))
			?.fg.toInts();

	const markup = markup_colors(theme);
	expect(color('# Review')).toEqual(
		RGBA.fromHex(markup.heading).toInts(),
	);
	expect(color('`inline`')).toEqual(
		RGBA.fromHex(markup.code).toInts(),
	);
	expect(color('*bold*')).toEqual(
		RGBA.fromHex(theme.accent).toInts(),
	);
	expect(color('const')).toEqual(
		RGBA.fromHex(theme.syntax.keyword).toInts(),
	);
	expect(color('"hello"')).toEqual(
		RGBA.fromHex(theme.syntax.string).toInts(),
	);
	expect(color('second */')).toEqual(
		RGBA.fromHex(theme.syntax.comment).toInts(),
	);

	input.setSelection(0, 8);
	const caret = input.logicalCursor;
	palette.current = themes[1];
	await ui.renderOnce();
	expect(input.getSelectedText()).toBe('# Review');
	expect(input.logicalCursor).toEqual(caret);
	expect(color('const')).toEqual(
		RGBA.fromHex(themes[1].syntax.keyword).toInts(),
	);
	input.clearSelection();
	palette.current = theme;
	input.deleteRange(2, 0, 2, 5);
	await ui.renderOnce();
	expect(color('const')).toEqual(RGBA.fromHex(theme.text).toInts());
	input.undo();
	await ui.renderOnce();
	expect(input.plainText).toBe(source);
	expect(color('const')).toEqual(
		RGBA.fromHex(theme.syntax.keyword).toInts(),
	);
});
