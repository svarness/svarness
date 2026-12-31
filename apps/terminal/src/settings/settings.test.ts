import {
	image_policy,
	remote_images,
	show_images,
} from '@svarness/app/settings/image-fields';
import { settings_rows } from '@svarness/app/settings/rows';
import { settings_sections } from '@svarness/app/settings/sections';
import {
	fields,
	Settings,
} from '@svarness/app/settings/settings.svelte';
import {
	database_view,
	row_hint,
} from '@svarness/app/settings/storage-fields';
import { gated_context } from '@svarness/app/settings/turn-settings';
import { Conversation } from '@svarness/core';
import type { ContextStore } from '@svarness/domain';
import type { ExtensionToggle } from '@svarness/domain/harness-api';
import { temp_folder } from '@svarness/domain/testing';
import { create_workspace_tools } from '@svarness/local';
import * as live from '@svarness/model';
import { themes } from '@svarness/presentation';
import { database_location } from '@svarness/store';
import { RGBA } from 'opentui-svelte/core';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { start_extensions } from '../extensions/index.ts';
import { open_live_model } from '../live-model.ts';
import { extension_workspace } from '../test/extensions.ts';
import {
	settings_store as memory,
	render_settings,
	test_models,
} from '../test/settings.ts';

async function open_panel(
	settings = new Settings(),
	width = 70,
	height = 30,
) {
	const ui = await render_settings(settings, width, height);

	const keys = ui.mockInput;

	const wait = (text: string) =>
		ui.waitForFrame((s) => s.includes(text));

	keys.pressKey('F2');
	const first = await wait('› › Model');

	return { ui, keys, wait, first };
}

const page_up = '\x1b[5~';
const page_down = '\x1b[6~';

test('preferences survive changing workspace', () => {
	const store = memory();
	store.setSetting('theme', 'No such theme');
	const a = new Settings(store, '/a');
	expect(a.theme).toBe(themes[0].name);
	expect(a.activity_display).toBe('compact');
	expect(a.auto_name).toBe('on');
	a.set('activity_display', 'expanded');
	a.set('auto_name', 'off');
	const b = new Settings(store, '/b');
	expect(b.activity_display).toBe('expanded');
	expect(b.auto_name).toBe('off');
});

test('Show images preserves area choices and does not control what the model receives', () => {
	const settings = new Settings();

	const areas = [
		'transcript',
		'composer',
		'files',
		'extensions',
	] as const;

	const shown = () =>
		areas.filter((area) => show_images(settings, area));

	expect(shown()).toEqual(areas);
	expect(remote_images(settings)).toBe('click');
	settings.set('images_composer', 'off');
	settings.set('show_images', 'off');
	expect(shown()).toEqual([]);
	expect(image_policy(settings)).toEqual({
		block: false,
		resize: false,
	});
	settings.set('block_images', 'on');
	settings.set('show_images', 'on');
	expect(shown()).toEqual(['transcript', 'files', 'extensions']);
});

test.each([48, 120])(
	'F2 saves remote fetching independently of file previews at %i columns',
	async (width) => {
		const store = memory();

		const { keys, wait } = await open_panel(
			new Settings(store),
			width,
		);

		await keys.typeText('file images');
		expect(await wait('› File images')).toContain('‹ On ›');
		keys.pressArrow('right');
		await wait('‹ Off ›');
		keys.pressEscape();
		await wait('› › Model');
		await keys.typeText('remote');
		expect(await wait('› Remote images')).toContain('‹ On click ›');
		keys.pressArrow('right');
		await wait('‹ Automatic ›');
		expect(remote_images(new Settings(store))).toBe('auto');
		keys.pressArrow('right');
		await wait('‹ Off ›');
		const saved = new Settings(store);
		expect(remote_images(saved)).toBe('off');
		expect(show_images(saved, 'files')).toBe(false);
		expect(show_images(saved, 'transcript')).toBe(true);
	},
);

test.each([48, 120])(
	'F2 saves the transcript scrollbar choice at %i columns',
	async (width) => {
		const store = memory();

		const { keys, wait } = await open_panel(
			new Settings(store),
			width,
		);

		await keys.typeText('scroll');
		expect(await wait('› Scroll')).toContain('‹ On ›');
		keys.pressArrow('right');
		await wait('‹ Off ›');
		expect(new Settings(store).scroll).toBe('off');
		keys.pressArrow('right');
		await wait('‹ Navigator ›');
		expect(new Settings(store).scroll).toBe('navigator');
	},
);

test.each([48, 120])(
	'F2 previews and saves the badge style at %i columns',
	async (width) => {
		const store = memory();

		const { keys, wait, ui } = await open_panel(
			new Settings(store),
			width,
		);

		await keys.typeText('badge');
		expect(await wait('› Status badges')).toContain('‹ Solid ›');
		keys.pressArrow('right');
		await wait('‹  Padded  ›');
		keys.pressArrow('right');
		await wait('‹  Soft  ›');
		keys.pressArrow('right');
		await wait('‹ ○ Quiet ›');
		keys.pressEscape();
		keys.pressEscape();
		await ui.waitForFrame((s) => !s.includes('Settings'));
		expect(new Settings(store).badge_style).toBe('quiet');
	},
);

test.each([48, 120])(
	'F2 saves independent Git status and diff styles at %i columns',
	async (width) => {
		const store = memory();

		const { keys, wait } = await open_panel(
			new Settings(store),
			width,
		);

		await keys.typeText('git');
		expect(await wait('› Git status')).toContain('‹ Accent ›');
		keys.pressArrow('right');
		await wait('‹ Muted ›');
		keys.pressArrow('down');
		expect(await wait('› Git diff')).toContain('‹ Off ›');
		keys.pressArrow('right');
		await wait('‹ Colour ›');
		const saved = new Settings(store);
		expect(saved.git_status).toBe('muted');
		expect(saved.git_diff).toBe('colour');
	},
);

test('compaction uses the saved token budget only while enabled', () => {
	const store = memory();
	const settings = new Settings(store);
	expect(settings.turn_options.compaction()).toEqual({
		enabled: true,
	});
	settings.set('compaction_keep', '40000');
	const saved = new Settings(store);
	expect(saved.turn_options.compaction()).toEqual({
		enabled: true,
		keep_recent_tokens: 40000,
	});
	saved.set('compaction', 'off');
	expect(saved.turn_options.compaction()).toEqual({ enabled: false });
});

test('Speed follows the model without carrying paid requests to other targets', () => {
	const store = memory();
	const settings = new Settings(store);
	const codex = { provider: 'openai-codex', model: 'gpt-6.3-astra' };
	const claude = { provider: 'anthropic', model: 'claude-opus-5' };

	const visible = () =>
		settings_rows(settings, undefined, 'speed').some(
			(row) => row.key === 'speed',
		);

	settings.session_model.select(codex);
	expect(visible()).toBe(true);
	expect(settings.speed).toBe('standard');
	settings.set('speed', 'fast');
	expect(settings.speed).toBe('fast');
	settings.session_model.select({ ...codex, provider: 'openai' });
	expect(visible()).toBe(true);
	expect(settings.speed).toBe('standard');
	settings.session_model.select(claude);
	expect(settings.speed).toBe('standard');
	settings.set('speed', 'fast');
	settings.session_model.select({ model: 'claude-opus-5-5' });
	expect(settings.speed).toBe('standard');
	settings.session_model.select({ model: 'claude-sonnet-5' });
	expect(visible()).toBe(false);
	settings.session_model.select(claude);
	expect(settings.speed).toBe('fast');
	settings.session_model.select(codex);
	settings.set('speed', 'standard');
	const reopened = new Settings(store);
	reopened.session_model.select(codex);
	expect(reopened.speed).toBe('standard');
	expect(
		reopened.requests().fast_for?.(claude.provider, claude.model),
	).toBe(true);
});

test('requests use provider defaults until saved choices override them', () => {
	const store = memory();
	const settings = new Settings(store);
	expect(settings.requests()).toEqual({
		fast_for: expect.any(Function),
		timeout_ms: undefined,
		max_retries: undefined,
		max_tokens: undefined,
		proxy: undefined,
	});
	settings.set('request_timeout', '120000');
	settings.set('request_retries', '0');
	settings.set('max_reply', '8192');
	settings.set('http_proxy', ' http://localhost:3128 ');
	expect(new Settings(store).requests()).toEqual({
		fast_for: expect.any(Function),
		timeout_ms: 120000,
		max_retries: 0,
		max_tokens: 8192,
		proxy: 'http://localhost:3128',
	});
});

test('the HTTP proxy must be an http or https URL', () => {
	const settings = new Settings();
	expect(() => settings.set('http_proxy', 'localhost:3128')).toThrow(
		'http:// or https://',
	);
	expect(() => settings.set('http_proxy', 'socks5://h:1')).toThrow();
	settings.set('http_proxy', '');
	expect(settings.http_proxy).toBe('');
});

test('steering and queue delivery settings survive reopening', () => {
	const store = memory();
	const settings = new Settings(store);
	expect(settings.turn_options.queue_modes()).toEqual({
		steering: 'all',
		follow_up: 'one-at-a-time',
	});
	settings.set('steering_mode', 'one-at-a-time');
	settings.set('follow_up_mode', 'all');
	const saved = new Settings(store);
	expect(saved.turn_options.queue_modes()).toEqual({
		steering: 'one-at-a-time',
		follow_up: 'all',
	});
});

test('Hidden env vars starts empty and persists explicit globs', () => {
	const store = memory();
	const settings = new Settings(store);
	expect(settings.hidden_env).toEqual([]);
	settings.set('shell_env', '*_DSN, *TOKEN*');
	const saved = new Settings(store);
	expect(saved.hidden_env).toEqual(['*_DSN', '*TOKEN*']);
});

test('F2 saves choices and text fields', async () => {
	const store = memory();

	const { keys, wait, ui } = await open_panel(
		new Settings(store, '/w'),
		84,
		24,
	);

	keys.pressKey(page_up);
	await wait('› › Appearance');
	keys.pressEnter();
	await wait('› ⌄ Appearance');
	keys.pressArrow('down');
	await wait('› Theme');
	keys.pressArrow('right');
	await wait(themes[1].name);
	keys.pressKey(page_down);
	keys.pressKey(page_down);
	await wait('› › Trust and permissions');
	keys.pressEnter();
	await wait('› ⌄ Trust and permissions');
	keys.pressArrow('down');
	await wait('› Project trust');
	keys.pressArrow('right');
	await wait('‹ Always ›');
	await keys.typeText('hidden');
	await wait('› Hidden env vars');
	keys.pressEnter();
	await wait('Enter save');
	await keys.typeText('MY_KEY');
	keys.pressEnter();
	await wait('  MY_KEY');
	keys.pressEscape();
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Settings'));
	const saved = new Settings(store, '/w');
	expect(saved.theme).toBe(themes[1].name);
	expect(saved.project_trust).toBe('always');
	expect(saved.shell_env).toBe('MY_KEY');
});

test.each([48, 120])(
	'F2 saves desktop notifications at %i columns',
	async (width) => {
		const store = memory();

		const { keys, wait } = await open_panel(
			new Settings(store),
			width,
		);

		await keys.typeText('notifications');
		expect(await wait('Desktop notifications')).toContain(
			'‹ Unfocused ›',
		);
		keys.pressEnter();
		await wait('‹ Always ›');
		expect(new Settings(store).desktop_notifications).toBe('always');
		keys.pressEnter();
		await wait('‹ Off ›');
		expect(new Settings(store).desktop_notifications).toBe('off');
		keys.pressArrow('down');
		expect(await wait('› Show in notifications')).toContain(
			'‹ Status ›',
		);
		keys.pressEnter();
		await wait('‹ Session ›');
		keys.pressEnter();
		await wait('‹ Preview ›');
		expect(new Settings(store).notification_detail).toBe('preview');
	},
);

test.each([48, 120])(
	'F2 saves Reduce motion without replacing splash and spinner choices at %i columns',
	async (width) => {
		const store = memory();
		const settings = new Settings(store);
		settings.set('title_spinner', 'braille');
		const { keys, wait } = await open_panel(settings, width);
		await keys.typeText('motion');
		expect(await wait('› Reduce motion')).toContain('‹ Off ›');
		keys.pressEnter();
		await wait('‹ On ›');
		expect(new Settings(store).reduce_motion).toBe('on');
		keys.pressArrow('left');
		await wait('‹ Off ›');
		const saved = new Settings(store);
		expect(saved.reduce_motion).toBe('off');
		expect(saved.splash).toBe('on');
		expect(saved.title_spinner).toBe('braille');
	},
);

test.each([48, 100])(
	'F2 moves help between choices without delaying selection at %i columns',
	async (width) => {
		const settings = new Settings();
		const { keys, wait, ui } = await open_panel(settings, width, 24);
		await keys.typeText('request');
		await wait('wait.');
		keys.pressArrow('down');
		const moving = await wait('› Request retries');
		expect(moving).toContain('How long to wait');
		expect(moving).not.toContain('policy.');
		expect(await wait('How many times')).toContain(
			'How long to wait',
		);
		settings.set('reduce_motion', 'on');
		await ui.renderOnce();
		const settled = ui.captureCharFrame();
		expect(settled).not.toContain('How long to wait');
		expect(settled).toContain('policy.');
		expect(settled).toContain('2 retries');
		expect(settled).toContain('Esc clear filter');
		keys.pressArrow('up');
		const timeout = await wait('› Request timeout');
		expect(timeout).toContain('How long to wait');
		expect(timeout).toContain('no explicit timeout');
	},
);

test('the context sidecar follows the setting on each turn', async () => {
	const store = memory();
	const settings = new Settings(store);

	const sidecar: ContextStore = {
		capture: () => ({ id: 'x', bytes: 0, lines: 0, chunks: 0 }),
		search: () => [],
		get: () => [],
	};

	const seen: (ContextStore | undefined)[] = [];

	const chat = new Conversation({
		model: {
			async reply({ context, on_event }) {
				seen.push(context);
				on_event({ type: 'text', delta: 'ok' });
			},
		},
		context: gated_context(settings, () => sidecar),
	});

	onTestFinished(() => chat.dispose());
	await chat.send('one');
	settings.set('context_sidecar', 'off');
	expect(new Settings(store).context_sidecar).toBe('off');
	await chat.send('two');
	settings.set('context_sidecar', 'on');
	await chat.send('three');
	expect(seen).toEqual([sidecar, undefined, sidecar]);
});

test('at 24 rows the settings title and the selected last row stay on screen', async () => {
	const settings = new Settings();
	settings.set('reduce_motion', 'on');
	const { keys, wait, first } = await open_panel(settings, 84, 24);

	expect(first).toContain('Settings');
	keys.pressKey(page_up);
	keys.pressEnter();
	await wait('› ⌄ Appearance');
	keys.pressKey(page_down);
	await wait('› › Model');
	keys.pressArrow('up');
	const last = await wait('› Spinner speed');
	expect(last).toContain('Settings');
	expect(last).toContain('Esc close');
	expect(last).not.toContain('› Model');
});

test('log retention and session limits persist independently', () => {
	const store = memory();
	const settings = new Settings(store);
	const field = (key: string) => fields.find((f) => f.key === key)!;
	expect(settings.retention_days).toBe('14');
	expect(settings.retention_events).toBe('100000');

	for (const key of ['session_days', 'undo_days'] as const) {
		expect(settings[key]).toBe('0');
		expect(settings.shown(field(key))).toBe('Forever');
	}

	settings.set('retention_days', '0');
	settings.set('retention_events', '1000000');
	settings.set('session_days', '90');
	settings.set('undo_days', '30');
	const saved = new Settings(store);
	expect(saved.shown(field('retention_days'))).toBe('No limit');
	expect(saved.shown(field('session_days'))).toBe('90 days');
	expect(saved.retention_days).toBe('0');
	expect(saved.retention_events).toBe('1000000');
	expect(saved.session_days).toBe('90');
	expect(saved.undo_days).toBe('30');
});

test('F2 styles commands, variables and the full database path separately from help text', async () => {
	const settings = new Settings();
	const path = '/data/local copy.db';
	settings.use_database(database_view({ path, source: 'saved' }));
	const { keys, wait, ui } = await open_panel(settings);
	await keys.typeText('database folder');
	await wait('from the saved setting.');
	const spans = ui.captureSpans().lines.flatMap((line) => line.spans);

	const colour = (text: string) =>
		spans.find((span) => span.text === text)?.fg.toInts();

	const { syntax } = themes[0];
	expect(colour('/reload')).toEqual(
		RGBA.fromHex(syntax.function).toInts(),
	);
	expect(colour('SVARNESS_DB_PATH')).toEqual(
		RGBA.fromHex(syntax.variable).toInts(),
	);
	expect(colour(path)).toEqual(RGBA.fromHex(syntax.string).toInts());
});

test('Database folder saves to config.json, not settings.json, and shows the active source', () => {
	const config = temp_folder('svarness-db-setting-');

	vi.stubEnv('XDG_CONFIG_HOME', config);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const env = { XDG_CONFIG_HOME: config };
	const store = memory();
	const settings = new Settings(store);
	const row = fields.find((f) => f.key === 'database_path')!;
	settings.use_database(
		database_view({ path: '/state/state.db', source: 'default' }),
	);
	expect(settings.shown(row)).toBe('default');
	expect(row_hint(row, settings.database)).toContain(
		'In use: /state/state.db, from the default.',
	);
	settings.set('database_path', '/data/svarness.db');
	expect(settings.shown(row)).toBe('/data/svarness.db');
	expect(store.getSetting('database_path')).toBeUndefined();
	expect(database_location(env)).toEqual({
		path: '/data/svarness.db',
		source: 'saved',
	});
	expect(() => settings.set('database_path', 'relative.db')).toThrow(
		'absolute path',
	);
	settings.set('database_path', '');
	expect(database_location(env).source).toBe('default');
	settings.use_database(
		database_view({ path: '/tmp/x.db', source: 'environment' }),
	);
	expect(row_hint(row, settings.database)).toContain(
		'In use: /tmp/x.db, from the SVARNESS_DB_PATH environment variable.',
	);
});

test.each([{ print: false }, { print: true }])(
	'a live session reports print mode to extensions (print: $print)',
	async ({ print }) => {
		const settings = new Settings(memory());
		const { cwd } = extension_workspace();

		const { extensions } = open_live_model(
			live,
			cwd,
			await create_workspace_tools(cwd),
			settings,
			await test_models(),
			{ print, extensions: [], approve: false },
		);

		const { found } = extensions.user;
		onTestFinished(() => found.dispose());
		await extensions.user.ready;
		await found.register((api) => {
			expect(api.interactive).toBe(!print);
		});
	},
);

test('a live settings group shows updates and toggle failures, and cleans up', async () => {
	const settings = new Settings();

	const toggle = vi.fn(async () => {
		throw new Error('Could not save');
	});

	let update!: (rows: readonly ExtensionToggle[]) => void;
	const stop = vi.fn();

	const slot = start_extensions({
		cwd: '',
		auth_path: '',
		extensions: settings.extensions,
	}).user;

	onTestFinished(() => slot.found.dispose());
	await slot.found.register(
		(api) =>
			api.register_settings_group({
				key: 'services',
				label: 'Connections',
				hint: 'Manage services',
				empty: 'Nothing connected',
				subscribe(publish) {
					update = publish;

					return stop;
				},
			}),
		'example',
	);

	const { keys, ui, wait, first } = await open_panel(settings);
	expect(first).toContain('› Extensions');
	keys.pressKey(page_up);
	keys.pressEnter();
	await wait('⌄ Extensions');
	keys.pressArrow('down');
	await wait('› Connections');
	keys.pressEnter();
	const frame = await wait('Settings › Connections');
	expect(frame).toContain('Esc back to settings');
	expect(frame).toContain('Nothing connected');
	update([
		{
			key: 'stable-id',
			label: 'Docs',
			value: 'Ready',
			hint: 'Toggle docs',
			toggle,
		},
	]);
	await wait('‹ Ready ›');
	keys.pressArrow('right');
	await wait('Could not save');
	expect(toggle).toHaveBeenCalledOnce();
	keys.pressEscape();
	await ui.waitForFrame(
		(s) =>
			s.includes('› Connections') &&
			!s.includes('Settings › Connections'),
	);
	slot.found.dispose();
	expect(stop).toHaveBeenCalledOnce();
	expect(settings.extensions.groups.size).toBe(0);
});

test('F2 search excludes unregistered controls and finds folded fields after Esc', async () => {
	const { keys, wait, ui } = await open_panel();
	await keys.typeText('sandbox');
	await wait('No matches');
	keys.pressEscape();
	await wait('› › Model');
	await keys.typeText('theme');
	expect(await wait('› Theme')).not.toContain('› Appearance');
	await keys.typeText('zzz');
	await wait('No matches');
	keys.pressEscape();
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Settings'));
});

test('each section starts folded and opens to just its own rows', () => {
	const settings = new Settings();
	settings.session_model.select({
		provider: 'openai-codex',
		model: 'gpt-6.3-astra',
	});
	settings.catalog = {
		provider_name: (id) => id,
		model: () => ({ thinking: ['off', 'low'] }),
	};
	const rows = () => settings_rows(settings, undefined, '');
	const sections = settings_sections.filter((s) => s.keys.length);
	expect(rows()).toMatchObject(
		sections.map((s) => ({
			label: `› ${s.title}`,
			count: s.keys.length,
		})),
	);
	const keys = sections.flatMap((s) => [...s.keys]);
	expect(new Set(keys).size).toBe(keys.length);

	for (const section of sections) {
		settings.folds.set(section.id, false);
		expect(
			rows()
				.filter((r) => r.kind !== 'heading')
				.map((r) => r.key),
		).toEqual(section.keys);
	}
});

test('opening a section closes the previous one and F2 remembers the open section', async () => {
	const { keys, ui, wait, first } = await open_panel();
	expect(first).toMatch(
		/› Turns and queue +Delivery, names, suggestions/,
	);
	keys.pressKey(page_down);
	await wait('› › Trust and permissions');
	keys.pressKey(page_down);
	expect(await wait('› › Turns and queue')).not.toContain(
		'Steering delivery',
	);
	keys.pressEnter();
	const open = await wait('Name sessions');
	expect(open).toContain('› ⌄ Turns and queue');
	const lines = open.split('\n');

	const heading = lines.findIndex((line) =>
		line.includes('⌄ Turns and queue'),
	);

	expect(lines[heading]).not.toContain(
		'Delivery, names, suggestions',
	);
	expect(
		lines[heading + 1].indexOf('Steering delivery'),
	).toBeGreaterThan(lines[heading].indexOf('Turns and queue'));
	keys.pressArrow('down');
	expect(await wait('› Steering delivery')).toMatch(
		/› Steering delivery.*\n.*Deliver steering messages/,
	);
	keys.pressArrow('up');
	await wait('› ⌄ Turns and queue');
	keys.pressArrow('left');
	await ui.waitForFrame(
		(s) =>
			s.includes('› › Turns and queue') &&
			!s.includes('Steering delivery'),
	);
	keys.pressArrow('right');
	await wait('› ⌄ Turns and queue');
	keys.pressKey(page_up);
	await wait('› › Trust and permissions');
	keys.pressEnter();
	await ui.waitForFrame(
		(s) =>
			s.includes('› ⌄ Trust and permissions') &&
			s.includes('› Turns and queue') &&
			!s.includes('Steering delivery'),
	);
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('Settings'));
	keys.pressKey('F2');
	await wait('⌄ Trust and permissions');
});

test('clicking another F2 row stops the text edit, so keys reach that row', async () => {
	const settings = new Settings();
	settings.set('reduce_motion', 'on');
	const { ui, keys, wait } = await open_panel(settings, 84);
	keys.pressKey(page_down);
	await wait('› › Trust and permissions');
	keys.pressEnter();
	await wait('› ⌄ Trust and permissions');

	const click = async (text: string) => {
		const lines = (await wait(text)).split('\n');
		const row = lines.findIndex((line) => line.includes(text));
		await ui.mockMouse.click(lines[row].indexOf(text), row);
	};

	await click('Hidden env vars');
	await wait('Enter save');
	await click('Project trust');
	await wait('‹ Always ›');
	keys.pressArrow('left');
	await wait('‹ Ask');
	expect(ui.captureCharFrame()).not.toContain('Enter save');
});
