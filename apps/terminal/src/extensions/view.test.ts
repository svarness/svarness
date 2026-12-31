import { Conversation } from '@svarness/core';
import type { ViewContext } from '@svarness/domain/harness-api';
import { until } from '@svarness/domain/testing';
import { expect, test, vi } from 'vite-plus/test';
import { render_app } from '../test/app.ts';
import { host_clipboard } from '../test/env.ts';
import {
	documented_extension,
	extension_workspace,
	render_extension,
} from '../test/extensions.ts';
import { offline_extensions, start_extensions } from './index.ts';

test.each([38, 108])(
	'a standalone view accepts Enter and clicks at %i columns and restores the draft',
	async (width) => {
		const live = extension_workspace();

		const runtime = start_extensions({
			...live,
			extension_files: [documented_extension(live.cwd, 'tally.ts')],
		});

		await runtime.user.ready;

		const { keys, mouse, frame, gone } = await render_extension(
			runtime,
			width,
		);

		await keys.typeText('private draft');
		await frame('private draft');
		const done = runtime.user.run('tally', '');
		expect(await frame('Count: 0')).not.toContain('private draft');
		keys.pressEnter();
		const rows = (await frame('Count: 1')).split('\n');
		const y = rows.findIndex((line) => line.includes('Add'));
		await mouse.click(rows[y].indexOf('Add'), y);
		await frame('Count: 2');
		keys.pressEscape();
		await done;
		await gone('Tally');
		await keys.typeText('!');
		await frame('private draft!');
	},
);

test('a live view keeps focus and the edit position across refresh, reorder and resize', async () => {
	const extensions = offline_extensions();

	const ui = await render_app(
		new Conversation({ model: { async reply() {} } }),
		{ extensions, width: 96 },
	);

	const keys = ui.mockInput;

	const frame = (text: string) =>
		ui.waitForFrame((s) => s.includes(text));

	const { view } = extensions.user.context(undefined, 'test').ui;
	let context!: ViewContext;
	let reversed = false;
	let submitted = '';
	const cleanup = vi.fn();

	const done = view!({
		title: 'Editor',
		mount(ctx) {
			context = ctx;
			ctx.focus('name');

			return cleanup;
		},
		on_key(key, ctx) {
			if (key.name === 'f2' && key.kind === 'press') {
				ctx.focus('finish');

				return true;
			}
		},
		render(ctx) {
			const fields = [
				{
					type: 'button',
					id: 'finish',
					label: 'Finish',
					on_press: ctx.close,
				},
				{
					type: 'input',
					id: 'name',
					placeholder: 'Type here',
					on_submit: async (value: string) => {
						await Promise.resolve();
						submitted = value;
					},
				},
			] as const;

			return {
				type: 'column',
				children: [
					{
						type: 'markdown',
						content: `*Area* ${ctx.width}x${ctx.height}`,
					},
					{ type: 'divider' },
					{
						type: 'box',
						border: true,
						children: [
							{
								type: 'code',
								language: 'ts',
								content: `const result = '${submitted}';`,
							},
						],
					},
					{
						type: 'row',
						children: (reversed ? fields.toReversed() : fields).map(
							(field) => ({ ...field, width: '50%' }),
						),
					},
				],
			};
		},
	});

	await frame('Area 94x22');
	await keys.typeText('ac');
	keys.pressArrow('left');
	reversed = true;
	context.refresh();
	ui.resize(40, 18);
	await frame('Area 38x16');
	await keys.typeText('b');
	keys.pressEnter();
	await frame("result = 'abc'");
	keys.pressKey('F2');
	await frame('› Finish');
	keys.pressEnter();
	await done;
	expect(context.signal.aborted).toBe(true);
	expect(cleanup).toHaveBeenCalledTimes(1);
});

test('scroll position survives refresh, Tab moves to the next control, unloading cancels queued views', async () => {
	const runtime = offline_extensions();
	const { frame, keys, gone } = await render_extension(runtime, 50);
	const { view } = runtime.user.context(undefined, 'test').ui;
	let context!: ViewContext;
	const cleanup = vi.fn();
	let title = 'First';

	const done = view!({
		title: 'Browser',
		mount(ctx) {
			context = ctx;

			return cleanup;
		},
		render: () => ({
			type: 'column',
			children: [
				{ type: 'text', content: title },
				{
					type: 'scroll',
					height: 4,
					id: 'results',
					children: Array.from({ length: 20 }, (_, i) => ({
						type: 'text',
						content: `line ${i}`,
					})),
				},
				{ type: 'button', label: 'Next', on_press: vi.fn() },
			],
		}),
	});

	const mount = vi.fn();

	const pending = view!({
		title: 'Waiting',
		mount,
		render: () => ({ type: 'text', content: 'Queued' }),
	});

	expect(await frame('line 0')).not.toContain('line 4');
	keys.pressArrow('down');
	await frame('line 4');
	title = 'Updated';
	context.refresh();
	expect(await frame(title)).toContain('line 4');
	keys.pressTab();
	await frame('› Next');
	runtime.user.found.dispose();
	await Promise.all([pending, done]);
	await gone('Browser');
	expect(cleanup).toHaveBeenCalledTimes(1);
	expect(context.signal.aborted).toBe(true);
	expect(mount).not.toHaveBeenCalled();
});

test('Tab reveals offscreen controls and a failed action leaves Esc and the next prompt usable', async () => {
	const runtime = offline_extensions();
	const { frame, keys } = await render_extension(runtime, 60);
	const ui = runtime.user.context(undefined, 'test').ui;

	const done = ui.view!({
		title: 'Actions',
		render: () => ({
			type: 'scroll',
			height: 3,
			children: [
				{ type: 'text', content: 'one\ntwo\nthree\nfour' },
				{
					type: 'button',
					label: 'Run',
					async on_press() {
						throw new Error('Action failed');
					},
				},
			],
		}),
	});

	const next = ui.panel({ kind: 'busy', title: 'Next prompt' });
	expect(await frame('one')).not.toContain('Run');
	keys.pressTab();
	await frame('› Run');
	keys.pressEnter();
	await frame('Action failed');
	keys.pressEscape();
	await done;
	await frame('Next prompt');
	keys.pressEscape();
	await next;
});

test.each([false, true])(
	'a controlled field (multiline: %s) can clear after submit without reporting a second edit',
	async (multiline) => {
		const runtime = offline_extensions();
		const { frame, keys } = await render_extension(runtime, 48);
		const ui = runtime.user.context(undefined, 'test').ui;
		const edits: string[] = [];
		let value = '';
		let submitted = '';

		const done = ui.view!({
			title: 'Entry',
			render: () => ({
				type: 'column',
				children: [
					{ type: 'text', content: 'Saved: ' + submitted },
					{
						type: 'input',
						multiline,
						value,
						placeholder: 'New value',
						on_input(text) {
							edits.push(text);
							value = text;
						},
						on_submit(text) {
							submitted = text;
							value = '';
						},
					},
				],
			}),
		});

		await frame('New value');
		await keys.typeText('x');
		await frame('x');
		keys.pressEnter();
		expect(await frame('Saved: x')).toContain('New value');
		expect(edits).toEqual(['x']);
		keys.pressEscape();
		await done;
	},
);

test.each([38, 108])(
	'the standalone scratchpad grows for multiline edits and restores the draft at %i columns',
	async (width) => {
		const live = extension_workspace();

		const runtime = start_extensions({
			...live,
			extension_files: [documented_extension(live.cwd, 'notes.ts')],
		});

		await runtime.user.ready;

		const { frame, keys, gone } = await render_extension(
			runtime,
			width,
		);

		await keys.typeText('private draft');
		const done = runtime.user.run('notes', '');
		const first = await frame('Add note');
		expect(first.match(/[┌╭]/g)).toHaveLength(1);

		const title = (f: string) =>
			f.split('\n').findIndex((row) => row.includes('Add note'));

		await keys.typeText('first');
		keys.pressEnter({ shift: true });
		await keys.pasteBracketedText('second\nthird');
		const grown = await frame('third');
		expect(title(grown)).toBeLessThan(title(first));
		expect(grown.indexOf('first')).toBeGreaterThan(
			grown.indexOf('Add note'),
		);
		keys.pressEnter();
		await keys.typeText('next');
		const saved = await frame('next');
		expect(saved).toMatch(
			/first\s+second\s+third[\s\S]*Add note[\s\S]*next/,
		);
		expect(title(saved)).toBe(title(first));
		keys.pressEnter();
		await keys.typeText('/');
		expect(await frame('/')).toContain('Checklist');
		keys.pressTab();
		await frame('- [ ]');
		keys.pressEscape();
		await done;
		await gone('Add note');
		await frame('private draft');
	},
);

test('frameless layouts use every cell and only frame explicit borders', async () => {
	const runtime = offline_extensions();
	const { frame, keys } = await render_extension(runtime, 52);
	const { view } = runtime.user.context(undefined, 'test').ui;

	const done = view!({
		title: 'Hidden',
		frame: false,
		render: (ctx) => ({
			type: 'column',
			children: [
				{
					type: 'row',
					border: false,
					children: [
						{
							type: 'text',
							content: 'Area ' + ctx.width + 'x' + ctx.height,
						},
					],
				},
				{
					type: 'box',
					border: true,
					children: [{ type: 'text', content: 'Inside' }],
				},
			],
		}),
	});

	const screen = await frame('Inside');
	expect(screen).toContain('Area 52x24');
	expect(screen).not.toContain('Hidden');
	expect(screen.match(/[┌╭]/g)).toEqual(['╭']);
	keys.pressEscape();
	await done;
});

test('a selected button stays highlighted while a multiline draft is focused and edited', async () => {
	const extensions = offline_extensions();

	const ui = await render_app(
		new Conversation({ model: { async reply() {} } }),
		{ extensions },
	);

	const { view } = extensions.user.context(undefined, 'test').ui;
	const edits = vi.fn();

	const done = view!({
		title: 'Edit',
		mount(ctx) {
			ctx.focus('editor');
		},
		render: () => ({
			type: 'column',
			children: [
				{
					type: 'button',
					label: 'Selected',
					selected: true,
					on_press: vi.fn(),
				},
				{ type: 'button', label: 'Other', on_press: vi.fn() },
				{
					type: 'input',
					id: 'editor',
					multiline: true,
					placeholder: 'Draft',
					on_input: edits,
				},
			],
		}),
	});

	await ui.waitForFrame((s) => s.includes('Draft'));
	await ui.mockInput.typeText('typed');
	await ui.waitForFrame((s) => s.includes('typed'));
	expect(edits).toHaveBeenLastCalledWith('typed');
	const spans = ui.captureSpans().lines.flatMap((line) => line.spans);

	const background = (label: string) =>
		spans.find((s) => s.text.includes(label))!.bg.toInts();

	expect(background('Selected')).not.toEqual(background('Other'));
	ui.mockInput.pressEscape();
	await done;
});

test('a following scroll area pauses above the bottom and resumes at the end', async () => {
	const runtime = offline_extensions();
	const { frame, keys } = await render_extension(runtime, 48);
	const { view } = runtime.user.context(undefined, 'test').ui;
	let context!: ViewContext;
	let count = 12;

	const done = view!({
		title: 'Build log',
		mount(ctx) {
			context = ctx;
		},
		render: () => ({
			type: 'column',
			children: [
				{ type: 'text', content: count + ' lines' },
				{
					type: 'scroll',
					height: 4,
					follow: true,
					children: Array.from({ length: count }, (_, i) => ({
						type: 'text',
						content: 'entry ' + i,
					})),
				},
			],
		}),
	});

	await frame('entry 11');
	count++;
	context.refresh();
	await frame('entry 12');
	keys.pressArrow('up');
	keys.pressArrow('up');
	await frame('entry 7');
	count++;
	context.refresh();
	const paused = await frame('14 lines');
	expect(paused).toContain('entry 7');
	expect(paused).not.toContain('entry 13');
	keys.pressKey('\x1b[F');
	await frame('entry 13');
	count++;
	context.refresh();
	await frame('entry 14');
	keys.pressEscape();
	await done;
});

test('a view can consume Ctrl+C to copy a selected result', async () => {
	const extensions = offline_extensions();

	const ui = await render_app(
		new Conversation({ model: { async reply() {} } }),
		{ extensions, exit_on_ctrl_c: false },
	);

	const context = extensions.user.context(undefined, 'test');
	const copy_text = (text: string) => context.ui.copy_text?.(text);
	host_clipboard.writeText.mockClear();
	host_clipboard.writeText.mockResolvedValueOnce({
		status: 'written',
	});

	const done = context.ui.view!({
		title: 'Results',
		on_key(key) {
			if (key.kind === 'press' && key.ctrl && key.name === 'c') {
				void copy_text('selected result');

				return true;
			}
		},
		render: () => ({
			type: 'text',
			content: 'selected result',
		}),
	});

	await ui.waitForFrame((frame) => frame.includes('selected result'));
	ui.mockInput.pressKey('c', { ctrl: true });
	await until(() => host_clipboard.writeText.mock.calls.length > 0);
	expect(host_clipboard.writeText.mock.calls.at(-1)?.[0]).toBe(
		'selected result',
	);
	ui.mockInput.pressEscape();
	await done;
});
