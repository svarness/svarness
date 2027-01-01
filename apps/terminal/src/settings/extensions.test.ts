import { settings_rows } from '@svarness/app/settings/rows';
import { Settings } from '@svarness/app/settings/settings.svelte';
import type { HarnessApi } from '@svarness/domain/harness-api';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { UserSlot } from '../extensions/user/index.ts';
import { render_settings, settings_store } from '../test/settings.ts';

const file = '/a/notes.ts';
const other = '/b/notes.ts';

const mode = {
	key: 'theme',
	label: 'Note mode',
	hint: 'How to show notes.',
	options: [
		{ value: 'f', label: 'Full' },
		{ value: 's', label: 'Short' },
	],
	default: 's',
} as const;

function notes(settings: Settings, id = file) {
	settings.extensions.add(
		id,
		'npm:@test/notes@1.0.0 (user)',
		id,
		'Notes',
	);
	const choices = settings.extensions.choices(id);
	const read = choices.register(mode);
	choices.publish();

	return read;
}

test('switches are registered once, read before startup and kept fixed until reload', () => {
	const store = settings_store();
	const { extensions } = new Settings(store);
	expect(extensions.add(file, 'Notes', file)).toBe(true);
	extensions.toggle(file);
	expect(extensions.add(file, 'Duplicate', 'ignored')).toBe(true);
	expect(extensions.list).toEqual([
		{
			id: file,
			label: 'Notes',
			hint: file,
			active: true,
			enabled: false,
		},
	]);
	const next = new Settings(store).extensions;
	expect(next.active(file)).toBe(false);
	expect(next.active(other)).toBe(true);
	expect(next.add(file, 'Notes', file)).toBe(false);
	next.toggle(file);
	expect(next.active(file)).toBe(false);
	expect(new Settings(store).extensions.active(file)).toBe(true);
});

test('provider controls are hidden without a registered provider', () => {
	const settings = new Settings();

	for (const label of [
		'sandbox network',
		'agents at once',
		'agent messages',
		'finished branch',
	])
		expect(settings_rows(settings, undefined, label)).toEqual([]);
});

test('an unpublished or invalid setting never reaches F2', () => {
	const settings = new Settings();
	settings.extensions.add(file, 'Notes', file);
	const choices = settings.extensions.choices(file);
	expect(() =>
		choices.register({ ...mode, default: 'absent' }),
	).toThrow(/default/);
	expect(() =>
		choices.register({
			...mode,
			options: [...mode.options, ...mode.options],
		}),
	).toThrow(/Duplicate option/);
	expect(choices.register(mode)()).toBe('s');
	expect(() => choices.register(mode)).toThrow(/Duplicate setting/);
	expect(settings_rows(settings, undefined, 'note mode')).toEqual([]);
});

test('input defaults must be valid and a rejected saved value stays on disk', () => {
	const store = settings_store();
	const { extensions } = new Settings(store);
	extensions.add(file, 'Notes', file);
	const fields = extensions.choices(file);

	const count = {
		kind: 'number',
		key: 'count',
		label: 'Copies',
		hint: 'Number of copies.',
		default: 1,
		validate: (n: number) =>
			n > 0 ? undefined : 'Choose at least one.',
	} as const;

	expect(() => fields.register({ ...count, default: 0 })).toThrow(
		'Choose at least one.',
	);
	fields.register(count);
	fields.publish();
	const key = extensions.rows[1].key;
	store.set_setting(key, '0');
	const next = new Settings(store).extensions.choices(file);
	expect(next.register(count)()).toBe(1);
	expect(store.get_setting(key)).toBe('0');
});

async function open_extensions(settings: Settings, width = 84) {
	const ui = await render_settings(settings, width, 30);
	const keys = ui.mockInput;

	const frame = (text: string) =>
		ui.waitForFrame((s) => s.includes(text));

	keys.pressKey('F2');
	await frame('› › Model');
	keys.pressKey('\x1b[5~');
	await frame('› › Extensions');
	keys.pressEnter();

	return { keys, frame };
}

test('F2 toggles extensions and edits their live choices', async () => {
	const store = settings_store();
	const settings = new Settings(store);
	const read = notes(settings);
	const { keys, frame } = await open_extensions(settings);
	const open = await frame('Notes');
	expect(open).toContain('⌄ Extensions');
	expect(open).not.toContain('Note mode');
	keys.pressArrow('down');
	const selected = await frame('› Notes');
	expect(selected).toContain('On ›');
	expect(selected).toContain('@test/notes@1.0.0');
	keys.pressEnter();
	expect(await frame('Settings › Notes')).toContain('Note mode');
	expect(await frame('› Enabled')).toContain('‹ On ›');
	keys.pressEnter();
	expect(await frame('‹ Off* ›')).toContain(
		'Pending: Off after /reload',
	);
	keys.pressEscape();
	const pending = await frame('Off* ›');
	expect(pending).toContain('Pending: Off after /reload');
	keys.pressEnter();
	await frame('Settings › Notes');
	keys.pressArrow('left');
	expect(await frame('‹ On ›')).not.toContain('Pending:');
	expect(new Settings(store).extensions.active(file)).toBe(true);
	keys.pressEscape();
	await frame('› Notes');
	await keys.typeText('note mode');
	const matched = await frame('How to show notes.');
	expect(matched).toContain('‹ Short ›');
	expect(matched).not.toContain('⌄ Extensions');
	expect(matched).not.toContain(file);
	keys.pressArrow('right');
	await frame('‹ Full ›');
	expect(read()).toBe('f');
	const saved = new Settings(store);
	expect(notes(saved)()).toBe('f');
	expect(notes(saved, other)()).toBe('s');
	expect(store.get_setting('theme')).toBeUndefined();
});

function registry({ extensions }: Settings) {
	const { found } = new UserSlot({
		auth_path: '',
		cwd: '',
		extensions,
	});

	onTestFinished(() => found.dispose());

	return found;
}

const panel = {
	key: 'notebook',
	label: 'Notebook',
	hint: 'Note display.',
	empty: 'No notes',
};

function notebook(api: HarnessApi) {
	const group = panel.key;
	const display = api.register_setting({ ...mode, group });

	const prefix = api.register_setting({
		key: 'prefix',
		group,
		label: 'Note prefix',
		hint: 'Before each note.',
		kind: 'text',
		default: '',
		validate: (value) =>
			value === '?' ? 'Choose a prefix.' : undefined,
	});

	const edits: string[] = [];
	let refresh!: () => void;

	api.register_settings_group({
		...panel,
		on_change(key) {
			edits.push(key);
			refresh();
		},
		subscribe(publish) {
			refresh = () =>
				publish([], [`Preview: ${prefix()}${display()}`]);
			refresh();

			return () => {};
		},
	});

	return { edits, display, prefix };
}

test('grouped fields validate, save and refresh one report per edit', async () => {
	const store = settings_store();
	const settings = new Settings(store);
	settings.extensions.add(file, 'Notes', file);
	settings.extensions.add(other, 'Other', other);
	const found = registry(settings);
	let book!: ReturnType<typeof notebook>;
	await found.register((api) => {
		book = notebook(api);
	}, file);
	const { keys, frame } = await open_extensions(settings);
	const open = await frame('Other');
	expect(open).toMatch(
		/⌄ Extensions.*\n.*Notes +On ›.*\n.*Other +On/,
	);
	expect(open).not.toContain('Notebook');
	expect(open).not.toContain('Note mode');
	await keys.typeText('notebook');
	await frame('› Notes');
	keys.pressEnter();
	expect(await frame('Settings › Notes')).toContain('Preview: s');
	await keys.typeText('prefix');
	const filtered = await frame('› Note prefix');
	expect(filtered).not.toContain('Note mode');
	expect(filtered).not.toContain('Enabled');
	keys.pressEnter();
	await frame('Enter save');
	await keys.typeText('?');
	keys.pressEnter();
	expect(await frame('Choose a prefix.')).toContain('Preview: s');
	expect(book.edits).toEqual([]);
	keys.pressBackspace();
	await keys.typeText('tag-');
	keys.pressEnter();
	await frame('Preview: tag-s');
	keys.pressEscape();
	await frame('› Enabled');
	keys.pressEscape();
	await frame('› › Model');
	await keys.typeText('note mode');
	await frame('‹ Short ›');
	keys.pressArrow('right');
	expect(await frame('Preview: tag-f')).toContain('‹ Full ›');
	expect(book.edits).toEqual(['prefix', 'theme']);
	found.dispose();
	await frame('No matches');
	expect(settings.extensions.groups.size).toBe(0);
	const reopened = registry(new Settings(store));
	await reopened.register((api) => {
		const saved = notebook(api);
		expect([saved.prefix(), saved.display()]).toEqual(['tag-', 'f']);
	}, file);
	expect(store.get_setting('theme')).toBeUndefined();
});

test('same keys in two extensions route edits and reports to their own group', async () => {
	const store = settings_store();
	const settings = new Settings(store);
	const found = registry(settings);
	const books: ReturnType<typeof notebook>[] = [];

	for (const source of [file, other])
		await found.register((api) => {
			books.push(notebook(api));
		}, source);

	const [first, second] = settings_rows(
		settings,
		undefined,
		'note mode',
	);

	expect(first.key).not.toBe(second.key);

	if (second.kind === 'extension') second.cycle(1);
	expect(books.map((book) => book.edits)).toEqual([[], ['theme']]);
	expect(
		Array.from(settings.extensions.groups.values(), (g) => g.report),
	).toEqual([['Preview: s'], ['Preview: f']]);
	found.dispose();

	if (second.kind === 'extension') second.cycle(1);
	expect(notes(new Settings(store), file)()).toBe('s');
	expect(notes(new Settings(store), other)()).toBe('f');
});

test('failed and stale registrations leave no group or searchable fields', async () => {
	const settings = new Settings();
	const found = registry(settings);
	let retained!: HarnessApi;
	const group = { ...panel, subscribe: () => () => {} };

	await expect(
		found.register((api) => {
			retained = api;
			api.register_settings_group(group);
			api.register_settings_group(group);
		}, file),
	).rejects.toThrow('Duplicate settings group');
	expect(() => retained.register_settings_group(group)).toThrow(
		'during setup',
	);
	expect(retained.register_setting(mode)()).toBe('s');
	await expect(
		found.register((api) => {
			api.register_setting({ ...mode, group: panel.key });
		}, file),
	).rejects.toThrow('Unknown settings group');
	expect(settings.extensions.groups.size).toBe(0);
	expect(settings_rows(settings, undefined, 'note mode')).toEqual([]);
});

async function jobs(settings: Settings, id = file) {
	settings.extensions.add(id, 'Jobs', id);

	const found = registry(settings);
	let images!: () => string;
	let limit!: () => number;

	await found.register((api) => {
		images = api.register_setting({
			kind: 'text',
			key: 'theme',
			label: 'Job images',
			hint: 'Provider and image.',
			placeholder: 'none',
			default: '',
			validate: (value) =>
				value && !value.includes('=')
					? 'Use provider=image.'
					: undefined,
		});
		limit = api.register_setting({
			kind: 'number',
			key: 'limit',
			label: 'Job limit',
			hint: 'How many jobs can run at once.',
			default: 2,
			validate: (n) =>
				Number.isSafeInteger(n) && n > 0
					? undefined
					: 'Use a positive integer.',
		});
	}, id);

	return () => [images(), limit()];
}

test('F2 edits and validates extension inputs', async () => {
	const store = settings_store();
	const settings = new Settings(store);
	const read = await jobs(settings);
	const { keys, frame } = await open_extensions(settings);
	expect(await frame('Jobs')).toContain('On ›');
	keys.pressArrow('down');
	await frame('› Jobs');
	keys.pressEnter();
	expect(await frame('Settings › Jobs')).toContain('Job limit');
	expect(await frame('Job images')).toContain('Enabled');
	keys.pressEscape();
	await frame('› Jobs');
	await keys.typeText('job');
	await frame('› Jobs');
	keys.pressArrow('down');
	expect(await frame('Enter edit')).toContain('none');
	keys.pressEnter();
	await frame('Enter save');
	await keys.typeText('dev');
	keys.pressEnter();
	expect(await frame('Use provider=image.')).toContain('Enter save');
	expect(read()).toEqual(['', 2]);
	await keys.typeText('=base');
	keys.pressEnter();
	expect(await frame('Enter edit')).toContain('dev=base');
	expect(read()).toEqual(['dev=base', 2]);
	keys.pressArrow('down');
	await frame('› Job limit');
	keys.pressEnter();
	await frame('Enter save');
	keys.pressBackspace();
	await keys.typeText('x');
	keys.pressEnter();
	await frame('Enter a finite number.');
	keys.pressBackspace();
	await keys.typeText('0');
	keys.pressEnter();
	await frame('Use a positive integer.');
	expect(read()).toEqual(['dev=base', 2]);
	keys.pressBackspace();
	await keys.typeText('3');
	keys.pressEnter();
	await frame('Enter edit');
	expect(read()).toEqual(['dev=base', 3]);
	keys.pressEnter();
	await frame('Enter save');
	await keys.typeText('4');
	keys.pressEscape();
	await frame('Enter edit');
	expect(read()).toEqual(['dev=base', 3]);
	const restored = new Settings(store);
	expect((await jobs(restored))()).toEqual(['dev=base', 3]);
	expect((await jobs(restored, other))()).toEqual(['', 2]);
	expect(store.get_setting('theme')).toBeUndefined();
});

test('collapsed extension pages keep empty-group notices and plain switches toggle inline', async () => {
	const store = settings_store();
	const settings = new Settings(store);
	settings.extensions.add(file, 'Servers', file);
	settings.extensions.add(other, 'Plain', other);
	const found = registry(settings);

	await found.register((api) => {
		api.register_settings_group({
			key: 'servers',
			label: 'MCP servers',
			hint: 'Turn servers on or off.',
			empty: 'No servers configured.',
			subscribe: (publish) => {
				publish([]);

				return () => {};
			},
		});
	}, file);

	const { keys, frame } = await open_extensions(settings);
	await frame('Plain');
	keys.pressArrow('down');
	expect(await frame('› Servers')).toContain(
		'Turn servers on or off.',
	);
	keys.pressEnter();
	const page = await frame('Settings › Servers');
	expect(page).toContain('› Enabled');
	expect(page).toContain('No servers configured.');
	keys.pressEscape();
	await frame('› Servers');
	keys.pressArrow('down');
	expect(await frame('› Plain')).toContain('‹ On ›');
	keys.pressArrow('left');
	expect(await frame('‹ Off* ›')).toContain(
		'Pending: Off after /reload',
	);
});
