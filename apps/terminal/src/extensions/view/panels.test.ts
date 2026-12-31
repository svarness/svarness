import { test_services } from '@svarness/app/test/services';
import { Conversation } from '@svarness/core';
import type { ViewContext } from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import { render_app } from '../../test/app.ts';
import { render_extension } from '../../test/extensions.ts';
import { offline_extensions } from '../index.ts';

test('a view prompts over a live draft, filters on hidden text and returns focus', async () => {
	const runtime = offline_extensions();

	const { frame, keys, gone } = await render_extension(runtime, 84);

	const ui = runtime.user.context(undefined, 'test').ui;
	let context!: ViewContext;
	let label = 'Behind the prompt';
	const intercepted = vi.fn();

	const done = ui.view!({
		title: 'Workspace',
		frame: false,
		mount(ctx) {
			context = ctx;
			ctx.focus('draft');
		},
		on_key: intercepted,
		render: () => ({
			type: 'row',
			height: '100%',
			children: [
				{
					type: 'column',
					width: 8,
					height: '100%',
					border: ['right'],
					children: [{ type: 'text', content: 'List' }],
				},
				{
					type: 'column',
					grow: 1,
					width: 0,
					children: [
						{ type: 'text', content: label },
						{
							type: 'input',
							multiline: true,
							id: 'draft',
							placeholder: 'Write',
						},
					],
				},
			],
		}),
	});

	const base = await frame('Write');
	expect(base.split('\n')[0]).toContain('│');
	expect(base).not.toContain('┌');
	await keys.typeText('ac');
	await frame('ac');
	keys.pressArrow('left');

	const name = context.panel!({
		kind: 'input',
		title: 'Create item',
		placeholder: 'Item name',
	});

	await frame('Item name');
	intercepted.mockClear();
	await keys.typeText('build');
	keys.pressEnter();
	expect(await name).toBe('build');
	await gone('Create item');
	expect(intercepted).not.toHaveBeenCalled();

	const pick = context.panel!({
		kind: 'pick',
		title: 'Choose item',
		options: [
			{ id: 'alpha', label: 'First' },
			{ id: 'beta', label: 'Second', search: 'backend' },
		],
	});

	await frame('First');
	label = 'Refreshed behind';
	context.refresh();
	await keys.typeText('BACK');
	const filtered = await frame('› Second');
	expect(filtered).not.toContain('First');
	expect(filtered).toContain('Refreshed behind');
	keys.pressEnter();
	expect(await pick).toBe('beta');
	await gone('Choose item');

	const cancel = context.panel!({
		kind: 'input',
		title: 'Dismiss me',
	});

	await frame('Dismiss me');
	keys.pressEscape();
	expect(await cancel).toBeUndefined();
	await gone('Dismiss me');
	await keys.typeText('b');
	await frame('abc');
	keys.pressEscape();
	await done;
});

test('closing a view settles open and queued prompts before the next top-level panel', async () => {
	const runtime = offline_extensions();
	const { frame, keys } = await render_extension(runtime, 72);
	const ui = runtime.user.context(undefined, 'test').ui;
	let context!: ViewContext;

	const done = ui.view!({
		title: 'Parent',
		mount(ctx) {
			context = ctx;
		},
		render: () => ({ type: 'text', content: 'Working area' }),
	});

	await frame('Working area');
	const active = context.panel!({ kind: 'input', title: 'Active' });
	const pending = context.panel!({ kind: 'input', title: 'Pending' });
	const next = ui.panel({ kind: 'busy', title: 'Next panel' });
	await frame('Active');
	context.close();
	expect(await Promise.all([active, pending, done])).toEqual([
		undefined,
		undefined,
		undefined,
	]);
	await frame('Next panel');
	keys.pressEscape();
	await next;
});

test('a slash command awaiting a view shows an idle contextual tab and restores the session title', async () => {
	const extensions = offline_extensions();
	let title = 'Edit note';
	let context!: ViewContext;
	await extensions.user.found.register((api) => {
		api.register_command({
			name: 'scratch',
			description: 'Edit notes',
			run: (_, ctx) =>
				ctx.ui.view!({
					title: 'Scratchpad',
					get tab_title() {
						return title;
					},
					mount(view) {
						context = view;
					},
					render: () => ({ type: 'text', content: title }),
				}),
		});
	});

	const rename_session = vi.fn();

	const services = test_services({
		session_name: () => 'Original session',
		rename_session,
	});

	const ui = await render_app(
		new Conversation({ model: { async reply() {} } }),
		{ extensions, services },
	);

	const set = vi.spyOn(ui.renderer, 'setTerminalTitle');
	await ui.mockInput.typeText('/scratch');
	ui.mockInput.pressEnter();
	await ui.waitForFrame((s) => s.includes('Edit note'));
	expect(set).toHaveBeenLastCalledWith(
		expect.stringMatching(/^○ Edit note/),
	);
	title = 'Saved note';
	context.refresh();
	await ui.waitForFrame((s) => s.includes('Saved note'));
	expect(set).toHaveBeenLastCalledWith(
		expect.stringMatching(/^○ Saved note/),
	);
	ui.mockInput.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Scratchpad'));
	expect(set).toHaveBeenLastCalledWith(
		expect.stringMatching(/^○ Original session/),
	);
	expect(rename_session).not.toHaveBeenCalled();
});
