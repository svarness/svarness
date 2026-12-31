import type {
	ExtensionFeed,
	ExtensionFeedRow,
	ExtensionPrompt,
} from '@svarness/domain/harness-api';
import { expect, test, vi } from 'vite-plus/test';
import {
	documented_extension,
	extension_workspace,
	render_extension,
} from '../test/extensions.ts';
import { offline_extensions, start_extensions } from './index.ts';

test('a standalone extension updates an expanded feed and unloads it', async () => {
	const live = extension_workspace();

	const extension_files = [
		documented_extension(live.cwd, 'ticks.ts'),
	];

	const runtime = start_extensions({ ...live, extension_files });

	await runtime.user.ready;
	const { frame, gone, keys } = await render_extension(runtime, 60);
	const open = runtime.user.run('ticks', '');
	await frame('Elapsed');
	keys.pressEnter();
	await frame('Ticks: 0');
	await frame('Ticks: 1');
	keys.pressEscape();
	await frame('Enter expand');
	keys.pressEnter();
	await frame('Esc back');
	runtime.user.found.dispose();
	await open;
	await gone('Elapsed');
});

async function screen(width: number) {
	const extensions = offline_extensions();

	return {
		...(await render_extension(extensions, width)),
		user: extensions.user,
		prompts: extensions.user.context(undefined, 'test').ui,
	};
}

const alpha = { id: 'a', label: 'Alpha', detail: 'First' };
const beta = { id: 'b', label: 'Beta', detail: 'Second' };

function live_picker(title = 'Members') {
	let publish!: (rows?: readonly ExtensionFeedRow[]) => void;
	const stop = vi.fn();

	const spec: ExtensionFeed = {
		kind: 'feed',
		title,
		selectable: true,
		subscribe(update) {
			publish = update;
			publish([alpha, beta]);

			return stop;
		},
	};

	return {
		spec,
		stop,
		update: (rows?: readonly ExtensionFeedRow[]) => publish(rows),
	};
}

test.each([44, 110])(
	'a live picker follows the highlighted ID across refreshes and returns it to the command at %i columns',
	async (width) => {
		const { user, keys, frame, gone } = await screen(width);
		const { spec, stop, update } = live_picker();
		await user.found.register((api) => {
			api.register_command({
				name: 'member',
				description: 'Choose a member',
				run: (_, ctx) => ctx.ui.panel(spec),
			});
		});
		const result = user.run('member', '');
		expect(await frame('Enter choose')).toContain('› Alpha');
		update([beta, { ...alpha, label: 'Renamed' }]);
		await frame('› Renamed');
		keys.pressArrow('up');
		await frame('› Beta');
		update([alpha, { ...beta, label: 'Updated' }]);
		await frame('› Updated');
		keys.pressEnter();
		expect(await result).toEqual({ kind: 'message', text: 'b' });
		await gone('Members');
		expect(stop).toHaveBeenCalledTimes(1);
	},
);

test.each([44, 110])(
	'feed panels retain prompt instructions, errors and footer at %i columns',
	async (width) => {
		const { prompts, frame, keys } = await screen(width);
		const { spec } = live_picker();

		const result = prompts.panel({
			...spec,
			text: 'Select a reviewer',
			detail: 'Available today',
			error: 'Previous choice unavailable',
			footer: 'Enter to confirm',
		});

		const shown = await frame('Previous choice unavailable');

		for (const label of [
			'Select a reviewer',
			'Available today',
			'Previous choice unavailable',
			'Enter to confirm',
		])
			expect(shown).toContain(label);
		keys.pressEnter();
		expect(await result).toBe('a');
	},
);

test('a live picker cannot choose a removed row and clicks return the current row ID', async () => {
	const { prompts, frame, mouse, keys } = await screen(60);
	const { spec, update } = live_picker();
	const result = prompts.panel(spec);
	await frame('› Alpha');
	update([{ label: 'Broken', detail: '' } as ExtensionFeedRow]);
	await frame('Invalid feed data');
	keys.pressEnter();
	update([beta]);
	await frame('› Beta');
	update([]);
	await frame('No entries');
	keys.pressEnter();
	update([alpha, beta]);
	const rows = (await frame('› Alpha')).split('\n');
	const y = rows.findIndex((line) => line.includes('Beta'));
	await mouse.click(rows[y].indexOf('Beta'), y);
	expect(await result).toBe('b');
});

test('Escape, abort and publisher close unsubscribe once and leave queued feeds independent', async () => {
	const { prompts, frame, gone, keys } = await screen(60);
	const escape = live_picker();
	const abort = live_picker('Next');
	const close = live_picker('Last');
	const cancel = new AbortController();
	const dismissed = prompts.panel(escape.spec);
	const cancelled = prompts.panel(abort.spec, cancel.signal);
	const finished = prompts.panel(close.spec);
	await frame('› Alpha');
	keys.pressEscape();
	keys.pressEnter();
	expect(await dismissed).toBeUndefined();
	await frame('Next');
	expect(escape.stop).toHaveBeenCalledTimes(1);
	escape.update();
	cancel.abort();
	expect(await cancelled).toBeUndefined();
	await frame('Last');
	expect(abort.stop).toHaveBeenCalledTimes(1);
	close.update();
	expect(await finished).toBeUndefined();
	await gone('Last');
	expect(close.stop).toHaveBeenCalledTimes(1);
});

test('aborting before mount and in the queue leaves other prompts and questions in order', async () => {
	const { prompts, frame, keys } = await screen(60);
	const loading = new AbortController();
	const skip = new AbortController();
	const busy = { kind: 'busy', title: 'Loading' } as const;
	const ask = prompts.panel.bind(prompts);
	expect(await ask(busy, AbortSignal.abort())).toBeUndefined();
	const first = ask(busy, loading.signal);

	const pick = ask({
		kind: 'pick',
		title: 'Destination',
		options: [
			{ id: 'a', label: 'Alpha' },
			{ id: 'b', label: 'Beta', description: 'Second' },
		],
	});

	const subscribe = vi.fn(() => vi.fn());

	const skipped = ask(
		{ kind: 'feed', title: 'Skipped', selectable: true, subscribe },
		skip.signal,
	);

	const question = prompts.confirm('Continue?');

	const input = ask({
		kind: 'input',
		title: 'Name',
		value: 'Default',
	});

	const last = ask({ kind: 'busy', title: 'Checking' });
	skip.abort();
	loading.abort();
	expect(await skipped).toBeUndefined();
	expect(await first).toBeUndefined();
	await frame('Beta  Second');
	keys.pressArrow('down');
	keys.pressEnter();
	expect(await pick).toBe('b');
	await frame('Continue?');
	keys.pressEnter();
	expect(await question).toBe(true);
	await frame('Default');
	keys.pressEnter();
	expect(await input).toBe('Default');
	await frame('Checking');
	keys.pressEscape();
	expect(await last).toBeUndefined();
	expect(subscribe).not.toHaveBeenCalled();
});

test('invalid or mutated panel data cannot break the picker or unmask a field', async () => {
	const { prompts, frame, keys } = await screen(64);
	const broken = { kind: 'pick', title: 'Broken' } as const;

	await expect(
		prompts.panel(broken as ExtensionPrompt),
	).rejects.toThrow('Invalid extension panel');

	const spec: ExtensionPrompt = {
		kind: 'secret',
		title: 'Private entry',
	};

	const answer = prompts.panel(spec);
	spec.kind = 'input';
	await frame('Private entry');
	await keys.typeText('private');
	expect(await frame('•••••••')).not.toContain('private');
	keys.pressEnter();
	expect(await answer).toBe('private');
});

test.each([44, 110])(
	'queued fields reset after a masked entry at %i columns',
	async (width) => {
		const { prompts, frame, keys } = await screen(width);

		const spec = {
			kind: 'secret',
			title: 'Credential',
			placeholder: 'Paste key',
			error: 'Key required',
		} as const;

		const first = prompts.panel(spec);
		const again = prompts.panel(spec);

		const optional = prompts.panel({
			kind: 'input',
			title: 'Note',
			allow_empty: true,
		});

		await frame('Key required');
		keys.pressEnter();
		await keys.typeText('secret');
		const masked = await frame('••••••');
		expect(masked).not.toContain('secret');
		keys.pressEnter();
		expect(await first).toBe('secret');
		expect(await frame('Paste key')).not.toContain('••••••');
		keys.pressEscape();
		expect(await again).toBeUndefined();
		await frame('Note');
		keys.pressEnter();
		expect(await optional).toBe('');

		using errors = vi.spyOn(console, 'error');
		const cancel = prompts.panel({ kind: 'input', title: 'Address' });
		await frame('Address');
		keys.pressEscape();
		expect(await cancel).toBeUndefined();
		expect(errors).not.toHaveBeenCalled();
	},
);
