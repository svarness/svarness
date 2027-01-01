import {
	mark_paste,
	read_pastes,
} from '@svarness/app/composer/pastes';
import { themes } from '@svarness/presentation';
import { once } from 'node:events';
import { testRender } from 'opentui-svelte';
import type { TextareaRenderable } from 'opentui-svelte/core';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { offline_extensions } from '../extensions/index.ts';
import { render_extension } from '../test/extensions.ts';
import ComposerField from './composer-field.svelte';

async function field(
	width = 72,
	enter_newline = false,
	expanded = false,
	kitty_keyboard = true,
) {
	let input!: TextareaRenderable;
	const submit = vi.fn();

	const ui = await testRender(ComposerField, {
		width,
		height: 24,
		kittyKeyboard: kitty_keyboard,
		props: {
			theme: themes[0],
			placeholder: 'Ask',
			focused: true,
			label: () => '',
			enter_newline,
			expanded,
			onchange() {},
			onready(node: TextareaRenderable) {
				input = node;
			},
			onsubmit: submit,
		},
	});

	onTestFinished(async () => ui.dispose());
	await ui.renderOnce();

	return { ui, input, keys: ui.mockInput, submit };
}

const shift = { shift: true };
const ctrl = { ctrl: true };

test.each([30, 104])(
	'repeated Home and End stay on one logical line with and without Shift at %i columns',
	async (width) => {
		const { ui, keys, input } = await field(width);
		const long = 'dogs 犬 🦉 and words across soft wraps';
		await keys.pasteBracketedText(`first\n${long}\nlast`);
		await ui.renderOnce();
		keys.pressArrow('up');
		keys.pressKey('END');
		keys.pressKey('END');
		expect(input.logicalCursor.row).toBe(1);
		keys.pressKey('HOME', shift);
		keys.pressKey('HOME', shift);
		expect(input.getSelectedText()).toBe(long);
		keys.pressKey('b', ctrl);
		expect(input.plainText).toBe(`first\n*${long}*\nlast`);
		keys.pressKey('HOME');
		keys.pressKey('HOME');
		expect(input.logicalCursor.row).toBe(1);
		keys.pressKey('END', shift);
		keys.pressKey('END', shift);
		keys.pressKey('(');
		expect(input.plainText).toBe(`first\n(*${long}*)\nlast`);
		await ui.renderOnce();
		expect(ui.captureCharFrame()).toContain('(*dogs 犬');
	},
);

test('newline opens one fence, works inside it and leaves submit on Enter', async () => {
	const { input, keys, submit } = await field();
	await keys.typeText('```ts');
	keys.pressKey('j', ctrl);
	expect(input.plainText).toBe('```ts\n\n```');
	await keys.typeText('- item');
	keys.pressEnter(shift);
	await keys.typeText('if (x) {');
	keys.pressEnter(shift);
	await keys.typeText('x');
	expect(input.plainText).toBe(
		'```ts\n- item\nif (x) {\n  x\n}\n```',
	);
	input.gotoBufferEnd();
	keys.pressEnter(shift);
	expect(input.plainText).to_end_with('```\n');
	input.gotoBufferHome();
	input.gotoLineEnd();
	keys.pressEnter(shift);
	expect(input.plainText.match(/```/g)).toHaveLength(2);
	expect(submit).not.toHaveBeenCalled();
	keys.pressEnter();
	expect(submit).toHaveBeenCalledOnce();
});

test('Enter in a multiline field continues tasks and numbered lists and exits an empty item', async () => {
	const { input, keys, submit } = await field(48, true);
	await keys.typeText('  - [x] write');
	keys.pressEnter();
	expect(input.plainText).toBe('  - [x] write\n  - [ ] ');
	keys.pressEnter();
	await keys.typeText('9. test');
	keys.pressEnter();
	expect(input.plainText).toBe('  - [x] write\n9. test\n10. ');
	expect(submit).not.toHaveBeenCalled();
});

test('pairing keeps single ticks and contractions literal and skips only generated closers', async () => {
	const { input, keys } = await field();
	const prose = "don't `x` 'one' \"two\" f([x])";
	await keys.typeText(prose);
	expect(input.plainText).toBe(prose);
	keys.pressKey('`');
	expect(input.plainText).toBe(prose + '`');
	keys.pressKey('{');
	expect(input.plainText).to_end_with('`{}');
	keys.pressBackspace();
	expect(input.plainText).toBe(prose + '`');
	await keys.pasteBracketedText(')');
	keys.pressArrow('left');
	keys.pressKey(')');
	expect(input.plainText).to_end_with('`))');
});

test('Tab shifts selected lines as one undoable edit, preserving paste markers', async () => {
	const { keys, input } = await field();
	const original = '🐕\n[paste]\nend';
	await keys.pasteBracketedText(original);
	const paste = { start: 3, end: 10, text: 'one\ntwo' };
	mark_paste(input, paste);
	input.setSelection(0, input.editBuffer.stringIndexToCellOffset(11));
	keys.pressTab();
	expect(input.plainText).toBe('  🐕\n  [paste]\nend');
	expect(read_pastes(input)).toEqual([
		{ ...paste, start: 7, end: 14 },
	]);
	keys.pressTab(shift);
	expect(input.plainText).toBe(original);
	keys.pressKey('z', ctrl);
	expect(input.plainText).toBe('  🐕\n  [paste]\nend');
	keys.pressKey('z', { ...ctrl, ...shift });
	expect(input.plainText).toBe(original);
	expect(read_pastes(input)).toEqual([paste]);
});

test('Alt+Y replaces only the last yank, cycling through earlier kills', async () => {
	const { keys, input } = await field();
	const alt = { meta: true };
	await keys.pasteBracketedText('🦉first');
	keys.pressKey('u', ctrl);
	await keys.typeText('second');
	keys.pressKey('u', ctrl);
	await keys.typeText('a b');
	keys.pressArrow('left');
	keys.pressKey('y', ctrl);
	expect(input.plainText).toBe('a secondb');
	keys.pressKey('y', alt);
	expect(input.plainText).toBe('a 🦉firstb');
	keys.pressKey('y', alt);
	expect(input.plainText).toBe('a secondb');
	keys.pressKey('!');
	keys.pressKey('y', alt);
	expect(input.plainText).toBe('a second!b');
});

test('consecutive word kills yank in reading order and line kills respect the caret', async () => {
	const { keys, input } = await field();
	await keys.typeText('hello brave world');
	keys.pressKey('w', ctrl);
	keys.pressKey('w', ctrl);
	expect(input.plainText).toBe('hello ');
	keys.pressKey('y', ctrl);
	expect(input.plainText).toBe('hello brave world');
	keys.pressKey('u', ctrl);
	expect(input.plainText).toBe('');
	keys.pressKey('y', ctrl);
	keys.pressKey('HOME');
	keys.pressArrow('right');
	keys.pressKey('k', ctrl);
	expect(input.plainText).toBe('h');
	keys.pressKey('y', ctrl);
	expect(input.plainText).toBe('hello brave world');
});

test('Tab edits a room selection but navigates a form without one; extensions keep first refusal', async () => {
	const runtime = offline_extensions();
	await runtime.user.found.register((api) => {
		api.on('key', (event, ctx) => {
			if (event.kind !== 'press' || !event.ctrl || event.name !== 'k')
				return;
			ctx.composer?.insert('!');

			return true;
		});
	});

	const { keys, frame } = await render_extension(runtime, 52);
	await keys.typeText('first');
	await frame('first');
	keys.pressKey('HOME', shift);
	keys.pressKey('i', { meta: true });
	await frame('_first_');

	const submit = vi.fn();

	const done = runtime.user.context(undefined, 'test').ui.view!({
		title: 'Room',
		render: () => ({
			type: 'column',
			children: [
				{
					type: 'composer',
					placeholder: 'Post here',
					extension_keys: true,
					on_submit: submit,
				},
				{ type: 'composer', placeholder: 'Next field' },
			],
		}),
	});

	await frame('Post here');
	keys.pressKey(']', ctrl);
	keys.pressEscape();
	await keys.typeText('second');
	keys.pressKey('HOME', shift);
	keys.pressTab();
	keys.pressTab(shift);
	keys.pressKey('c', { meta: true });
	keys.pressKey('k', ctrl);
	keys.pressEnter();
	expect(submit).toHaveBeenCalledExactlyOnceWith('`second`!', []);
	keys.pressKey('u', ctrl);
	keys.pressTab();
	keys.pressKey('y', ctrl);
	await keys.typeText('third');
	const shown = await frame('third');
	expect(shown).not.toContain('Next field');
	expect(shown).not.toContain('second');
	keys.pressEscape();
	await done;
	await frame('_first_');
});

test.each([true, false])(
	'character jumps stay on the logical line (Kitty: %s)',
	async (kitty) => {
		const { keys, input, ui } = await field(25, false, false, kitty);
		await keys.pasteBracketedText(
			'outside\nx 🦉 abc x and another wrapped x\noutside',
		);
		input.gotoLine(1);

		const caret = () =>
			input.editBuffer.cellOffsetToStringIndex(input.cursorOffset);

		const middle = input.plainText.indexOf('x and');
		keys.pressKey(']', ctrl);
		keys.pressKey('x');
		expect(caret()).toBe(middle);
		keys.pressKey(']', ctrl);
		keys.pressKey('x');
		expect(caret()).toBe(input.plainText.lastIndexOf('x'));
		keys.pressKey(']', { ctrl: true, meta: true });
		keys.pressKey('x');
		expect(caret()).toBe(middle);
		keys.pressKey(']', ctrl);
		keys.pressKey('u');
		expect(caret()).toBe(middle);
		keys.pressKey(']', ctrl);
		const escaped = once(ui.renderer.keyInput, 'keypress');
		keys.pressEscape();
		await escaped;
		keys.pressKey('!');
		expect(input.plainText).toContain('abc !x and');
	},
);

test('expanded composer follows terminal height', async () => {
	const { ui, input } = await field(80, false, true);
	expect(input.height).toBe(14);
	ui.resize(48, 18);
	await ui.renderOnce();
	expect(input.height).toBe(10);
});
