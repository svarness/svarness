import { test_services } from '@svarness/app/test/services';
import { Conversation } from '@svarness/core';
import type {
	ExtensionComposer,
	ViewContext,
} from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import { render_app } from '../../test/app.ts';
import { render_extension } from '../../test/extensions.ts';
import { image_files, png } from '../../test/image.ts';
import { offline_extensions } from '../index.ts';

test('view completions and history stay local', async () => {
	const runtime = offline_extensions();

	const { keys, frame, gone } = await render_extension(runtime, 84);

	const { view } = runtime.user.context(undefined, 'test').ui;
	await keys.typeText('private draft');
	let value = '';
	const sent: string[] = [];

	const done = view!({
		title: 'Review',
		render: () => ({
			type: 'column',
			children: [
				{ type: 'text', content: 'Sent: ' + sent.length },
				{
					type: 'composer',
					placeholder: 'Review here',
					value,
					history: sent,
					on_input(text) {
						value = text;
					},
					get_completions(text, caret) {
						if (!text.slice(0, caret).endsWith('@')) return;

						return {
							title: 'People',
							start: caret - 1,
							options: [
								{ id: '@amy', label: 'Amy' },
								{ id: '@lee', label: 'Lee' },
							],
						};
					},
					on_submit(text) {
						sent.push(text);
						value = '';
					},
				},
				{ type: 'button', label: 'Finish', on_press: vi.fn() },
			],
		}),
	});

	await frame('Review here');
	await keys.typeText('/review !');
	keys.pressArrow('left');
	await keys.typeText('@');
	await frame('People');
	keys.pressArrow('down');
	keys.pressTab();
	await frame('/review @lee!');
	keys.pressEnter();
	expect(await frame('Sent: 1')).toContain('Review here');
	expect(sent).toEqual(['/review @lee!']);
	await keys.typeText('next');
	keys.pressArrow('up');
	await frame('/review @lee!');
	keys.pressArrow('down');
	await frame('next');
	await keys.typeText('@');
	await frame('People');
	keys.pressEscape();
	expect(await gone('People')).toContain('next@');
	keys.pressEscape();
	await done;
	await frame('private draft');
});

test('a completion can address typed text and equal history entries keep independent destinations', async () => {
	const runtime = offline_extensions();
	const { keys, frame } = await render_extension(runtime, 75);
	let recipient = 'main';

	const done = runtime.user.context(undefined, 'test').ui.view!({
		title: 'Channel',
		render: () => ({
			type: 'composer',
			title: 'Notify ' + recipient,
			history: ['hey @amy', 'hey @amy'],
			on_recall(index) {
				recipient = index === undefined ? 'amy' : 'entry ' + index;
			},
			get_completions(text) {
				if (text !== 'hey @amy') return;

				return {
					title: 'Members',
					start: 4,
					options: [{ id: '@amy', label: 'Amy' }],
					on_complete(id) {
						recipient = id.slice(1);
					},
				};
			},
		}),
	});

	await frame('Notify main');
	await keys.typeText('hey @amy');
	await frame('Members');
	keys.pressTab();
	await frame('Notify amy');
	keys.pressKey('p', { meta: true });
	await frame('Preview: Notify amy');
	keys.pressKey('p', { meta: true });

	for (const [dir, target] of [
		['up', 'entry 1'],
		['up', 'entry 0'],
		['down', 'entry 1'],
		['down', 'amy'],
	] as const) {
		keys.pressArrow(dir);
		await frame('Notify ' + target);
	}

	keys.pressEscape();
	await done;
});

test('editor handles and opt-in extension keys target only the focused field', async () => {
	const runtime = offline_extensions();
	let retained: ExtensionComposer | undefined;
	await runtime.user.found.register((api) => {
		api.on('key', (event, ctx) => {
			if (event.name !== 'z' || event.kind !== 'press') return;
			retained = ctx.composer;
			retained?.insert('犬');

			return true;
		});
	});
	const { keys, frame } = await render_extension(runtime, 60);
	let context!: ViewContext;
	const submit = vi.fn();

	const done = runtime.user.context(undefined, 'test').ui.view!({
		title: 'Editor',
		mount(view) {
			context = view;
		},
		render: () => ({
			type: 'column',
			children: [
				{
					type: 'composer',
					id: 'one',
					extension_keys: true,
					placeholder: 'First',
					submit_key: 'ctrl+enter',
					on_submit: submit,
				},
				{ type: 'composer', id: 'two', placeholder: 'Second' },
			],
		}),
	});

	await frame('First');
	context.composer!.set('🦉x', 2);
	await keys.typeText('z');
	await frame('🦉犬x');
	expect(retained!.caret()).toBe(3);
	keys.pressEnter();
	await keys.typeText('!');
	await frame('!x');
	expect(submit).not.toHaveBeenCalled();
	keys.pressEnter({ ctrl: true });
	expect(submit).toHaveBeenCalledExactlyOnceWith('🦉犬\n!x', []);
	keys.pressTab();
	await keys.typeText('z');
	await frame('z');
	expect(context.composer!.text()).toBe('z');
	expect(retained!.text()).toBe('');
	const second = context.composer!;
	const prompt = context.panel!({ kind: 'busy', title: 'Working' });
	await frame('Working');
	expect(context.composer).toBeUndefined();
	second.insert('wrong');
	keys.pressEscape();
	await prompt;
	await frame('🦉犬');
	expect(context.composer!.text()).toBe('z');
	keys.pressEscape();
	await done;
	expect(second.text()).toBe('');
});

test('file completion inserts a path; opt-in image submission uses workspace files, not chat', async () => {
	const { dir, write } = image_files();
	write('picture.png');
	const extensions = offline_extensions();
	const chat = new Conversation({ model: { async reply() {} } });

	const ui = await render_app(chat, {
		extensions,
		cwd: dir,
		services: test_services({
			async read_file() {
				return 'file preview contents';
			},
			async list_files() {
				return { entries: ['my file.ts'], omitted: false };
			},
		}),
	});

	const { mockInput: keys } = ui;
	const submit = vi.fn();
	const navigate = vi.fn();

	const done = extensions.user.context(undefined, 'test').ui.view!({
		title: 'Files',
		on_key(key) {
			if (key.ctrl && key.name === 'g') {
				navigate();

				return true;
			}

			return key.name === 'tab';
		},
		render: () => ({
			type: 'composer',
			files: true,
			images: true,
			placeholder: 'Add files',
			on_submit: submit,
		}),
	});

	await ui.waitForFrame((s) => s.includes('Add files'));
	await keys.typeText('@my');
	await ui.waitForFrame((s) => s.includes('my file.ts'));
	keys.pressKey('g', { ctrl: true });
	expect(navigate).not.toHaveBeenCalled();
	await ui.waitForFrame((s) => s.includes('file preview contents'));
	keys.pressTab();
	await keys.typeText('f');
	await ui.waitForFrame(
		(s) => s.includes('@myf') && s.includes('my file.ts'),
	);
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('@"my file.ts"'));
	expect(submit).not.toHaveBeenCalled();
	keys.pressKey('g', { ctrl: true });
	expect(navigate).toHaveBeenCalledOnce();
	await keys.pasteBracketedText('picture.png');
	keys.pressEnter();
	await vi.waitFor(() => expect(submit).toHaveBeenCalledOnce());
	expect(submit.mock.calls[0][0]).toMatch(/^@"my file.ts" .*1/);
	expect(submit.mock.calls[0][1]).toEqual([
		{
			name: 'picture.png',
			mime: 'image/png',
			bytes: png().length,
			data: png().toString('base64'),
		},
	]);
	expect(chat.messages).toEqual([]);
	keys.pressEscape();
	await done;
});
