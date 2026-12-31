import { test_services } from '@svarness/app/test/services';
import { Conversation } from '@svarness/core';
import { until } from '@svarness/domain/testing';
import { TextareaRenderable } from 'opentui-svelte/core';
import { expect, test, vi } from 'vite-plus/test';
import { offline_extensions } from './extensions/index.ts';
import { render_app } from './test/app.ts';
import { frame_with } from './test/frames.ts';

function focused(ui: Awaited<ReturnType<typeof render_app>>) {
	const field = ui.renderer.currentFocusedRenderable;

	if (!(field instanceof TextareaRenderable))
		throw new Error('Expected a focused composer');

	return field;
}

const model = { async reply() {} };

test('room command targets stay inline after prose and run only on send', async () => {
	const extensions = offline_extensions();
	const sent: string[] = [];
	await extensions.user.found.register((api) => {
		api.register_command({
			name: 'room',
			description: 'Notify room',
			async run(args) {
				sent.push(args);

				return 'sent';
			},
		});
		api.register_mentions({
			command: '/room',
			title: 'Recipients',
			scoped_title: 'Members',
			async targets() {
				return [
					{
						name: 'all',
						kind: 'Room',
						command: '/room',
						detail: 'Review',
					},
				];
			},
		});
	});

	const ui = await render_app(new Conversation({ model }), {
		extensions,
		services: test_services(),
	});

	const keys = ui.mockInput;
	await keys.typeText('Please @al');
	await frame_with(ui, 'Review');
	keys.pressTab();
	await frame_with(ui, 'To Room: all');
	await keys.typeText('check');
	expect(focused(ui).plainText).toBe('Please @all check');
	expect(sent).toEqual([]);
	keys.pressEnter();
	await until(() => sent.length === 1);
	expect(sent).toEqual(['@all Please check']);
	await ui.waitForFrame(() => focused(ui).plainText === '');
	await keys.typeText('/room @al');
	await frame_with(ui, 'Members');
	keys.pressTab();
	expect(focused(ui).plainText).toBe('/room @all ');
});

for (const width of [48, 120]) {
	test(`wrapped rows move before history in chat and views at ${width} columns`, async () => {
		const extensions = offline_extensions();
		const history = ['old prompt'];

		const ui = await render_app(new Conversation({ model }), {
			width,
			extensions,
			earlier_prompts: () => history,
		});

		const keys = ui.mockInput;
		const wrapped = 'x'.repeat(width + 5);

		async function exercise() {
			await keys.pasteBracketedText(wrapped);
			await frame_with(ui, 'xxxxxxxxxx');
			const field = focused(ui);
			expect(field.visualCursor.visualRow).toBe(1);
			keys.pressArrow('up');
			expect(field.plainText).toBe(wrapped);
			const caret = field.cursorOffset;
			expect(caret).toBeLessThan(width);
			keys.pressArrow('up');
			await frame_with(ui, 'old prompt');
			keys.pressArrow('down');
			await frame_with(ui, 'xxxxxxxxxx');
			expect(field.cursorOffset).toBe(caret);
			keys.pressArrow('down');
			expect(field.cursorOffset).toBeGreaterThan(caret);
		}

		await exercise();

		const done = extensions.user.context(undefined, 'test').ui.view!({
			title: 'Notes',
			render: () => ({
				type: 'composer',
				placeholder: 'View draft',
				history,
			}),
		});

		await frame_with(ui, 'View draft');
		await exercise();
		keys.pressEscape();
		await done;
	});
}

test('Down restores a selected recipient and caret, even with a large paste before the address', async () => {
	const extensions = offline_extensions();
	const send = vi.fn(async (_body: string) => 'sent');
	await extensions.user.found.register((api) => {
		api.register_mentions({
			command: '/room',
			title: 'Recipients',
			scoped_title: 'Members',
			async targets() {
				return [
					{ name: 'Scout', kind: 'Session', detail: 'test', send },
				];
			},
		});
	});
	const chat = new Conversation({ model });

	const ui = await render_app(chat, {
		extensions,
		services: test_services(),
		earlier_prompts: () => ['older'],
	});

	const keys = ui.mockInput;
	const paste = '字'.repeat(1001);
	await keys.pasteBracketedText(paste);
	await frame_with(ui, '[paste #1 1001 chars]');
	await keys.typeText(' @sc');
	await frame_with(ui, 'Scout');
	keys.pressTab();
	await frame_with(ui, 'To Session: Scout');
	await keys.typeText('now');
	keys.pressArrow('left');
	keys.pressArrow('up');
	expect(await frame_with(ui, 'older')).not.toContain(
		'To Session: Scout',
	);
	keys.pressArrow('down');
	await frame_with(ui, 'To Session: Scout');
	await keys.typeText('!');
	keys.pressEnter();
	await until(() => send.mock.calls.length === 1);
	expect(send).toHaveBeenCalledWith(paste + ' no!w');
	expect(chat.messages).toHaveLength(0);
});

test('large paste is atomic, undoable and expands only the real marker on submit and recall', async () => {
	const chat = new Conversation({ model });
	const ui = await render_app(chat);
	const keys = ui.mockInput;

	const paste = Array.from(
		{ length: 11 },
		(_, i) => 'line ' + i,
	).join('\r\n');

	const literal = '[paste #1 +11 lines]';
	await keys.pasteBracketedText('🦉' + literal + ' ');
	await keys.pasteBracketedText(paste);
	await frame_with(ui, literal + ' ' + literal);
	const field = focused(ui);
	field.undo();
	expect(field.plainText).toBe('🦉' + literal + ' ');
	field.redo();
	keys.pressBackspace();
	expect(field.plainText).toBe('🦉' + literal + ' ');
	field.undo();
	await frame_with(ui, literal + ' ' + literal);
	keys.pressEnter();
	await until(() => chat.messages.length > 0);

	const expected =
		'🦉' + literal + ' ' + paste.replaceAll('\r\n', '\n');

	expect(chat.messages[0].text).toBe(expected);
	keys.pressArrow('up');
	expect(field.plainText).toBe(expected);
});

test('Ctrl+G expands pasted text in place for editing', async () => {
	const ui = await render_app(new Conversation({ model }));
	const keys = ui.mockInput;
	const paste = '字'.repeat(1001);
	await keys.typeText('end');
	keys.pressKey('a', { ctrl: true });
	await keys.pasteBracketedText(paste);
	await frame_with(ui, '[paste #1 1001 chars]end');
	keys.pressKey('g', { ctrl: true });
	await frame_with(ui, 'Expand pasted text');
	await keys.typeText('Expand pasted');
	keys.pressEnter();
	await frame_with(ui, '字字字');
	await keys.typeText('!');
	expect(focused(ui).plainText).toBe(paste + '!end');
});
