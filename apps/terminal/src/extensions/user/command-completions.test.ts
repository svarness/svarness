import type { ExtensionSlashCommand } from '@svarness/domain/harness-api';
import { SvelteMap } from 'svelte/reactivity';
import { expect, test, vi } from 'vite-plus/test';
import { render_extension } from '../../test/extensions.ts';
import { offline_extensions } from '../index.ts';

const paint: ExtensionSlashCommand = {
	name: 'paint',
	description: 'Pick a colour',
	takes_args: true,
	run: (args) => `Painted: ${args}`,
};

test.each([
	['/storage c', 'compact'],
	['/observability 2', '24h'],
] as const)(
	'Tab completes %s without extensions',
	async (draft, choice) => {
		const { keys, frame } = await render_extension(
			offline_extensions(),
			84,
		);

		await keys.typeText(draft);
		await frame('› ' + choice);
		keys.pressTab();
		await frame(draft.slice(0, -1) + choice);
	},
);

test('a command without a completer runs with the typed arguments', async () => {
	const runtime = offline_extensions();
	await runtime.user.found.register((api) => {
		api.register_command(paint);
	});
	const { keys, frame } = await render_extension(runtime, 60);
	await keys.typeText('/paint red');
	expect(await frame('/paint red')).not.toContain('› ');
	keys.pressEnter();
	await frame('Painted: red');
});

test('command arguments use live matches, dismiss and insert without running', async () => {
	const runtime = offline_extensions();
	const colours = new SvelteMap([['tone blue', 'Ocean']]);
	await runtime.user.found.register((api) => {
		api.register_command({
			...paint,
			get_argument_completions(prefix) {
				return [...colours].flatMap(([id, label]) =>
					id.startsWith(prefix) && id !== prefix
						? [{ id, label, description: 'Swatch' }]
						: [],
				);
			},
		});
	});

	const { keys, frame, gone } = await render_extension(runtime, 84);

	await keys.typeText('/paint tone b');
	await frame('› Ocean  Swatch');
	colours.set('tone blue', 'Sky');
	await frame('› Sky');
	keys.pressEscape();
	expect(await gone('› Sky')).toContain('/paint tone b');
	await keys.typeText('l');
	await frame('› Sky');
	await keys.typeText('ue');
	expect(await gone('› Sky')).toContain('/paint tone blue');
	keys.pressBackspace();
	await frame('› Sky');
	keys.pressTab();
	expect(await frame('/paint tone blue')).not.toContain('› Sky');
	await keys.typeText('now');
	keys.pressEnter();
	await frame('Painted: tone blue now');
});

test('a failed completer leaves the command usable', async () => {
	const runtime = offline_extensions();
	await runtime.user.found.register((api) => {
		api.register_command({
			...paint,
			get_argument_completions() {
				throw new Error('No palette');
			},
		});
	});
	const { keys, frame } = await render_extension(runtime, 60);
	await keys.typeText('/paint red');
	await frame('/paint argument completion failed.');
	keys.pressEnter();
	await frame('Painted: red');
});

test('only a published command completes the draft, until unload', async () => {
	const runtime = offline_extensions();
	const { found } = runtime.user;
	const { keys, frame, gone } = await render_extension(runtime, 60);
	const failed = vi.fn(() => [{ id: 'red', label: 'Red' }]);
	await expect(
		found.register((api) => {
			api.register_command({
				...paint,
				get_argument_completions: failed,
			});
			throw new Error('setup failed');
		}),
	).rejects.toThrow('setup failed');
	await keys.typeText('/paint r');
	await frame('/paint r');
	const complete = vi.fn(() => [{ id: 'rose', label: 'Rose' }]);
	await found.register((api) => {
		api.register_command({
			...paint,
			get_argument_completions: complete,
		});
	});
	await frame('› Rose');
	expect(complete).toHaveBeenCalledWith('r', {
		saved_conversations: expect.any(Function),
	});
	found.dispose();
	expect(await gone('› Rose')).toContain('/paint r');
	complete.mockClear();
	await keys.typeText('o');
	await frame('/paint ro');
	expect(complete).not.toHaveBeenCalled();
	expect(failed).not.toHaveBeenCalled();
});
