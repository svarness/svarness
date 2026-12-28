import {
	model_label,
	model_options,
} from '@svarness/app/models/choices';
import { Settings } from '@svarness/app/settings/settings.svelte';
import { expect, test, vi } from 'vite-plus/test';
import {
	render_settings,
	settings_store,
	test_models,
} from './test/settings.ts';

test.each([48, 120])(
	'F2 shows the effective thinking level without replacing the saved preference at %i columns',
	async (width) => {
		const access = await test_models();
		const settings = new Settings(settings_store(), '/w', access);
		settings.session_model.select({
			provider: 'openai',
			model: 'gpt-5-pro',
			thinking: 'off',
		});
		const ui = await render_settings(settings, width, 30, access);
		ui.mockInput.pressKey('F2');
		await ui.waitForFrame((s) => s.includes('› › Model'));
		await ui.mockInput.typeText('thinking');

		const frame = await ui.waitForFrame((s) =>
			s.includes('› Thinking'),
		);

		expect(frame).toMatch(/› Thinking +(?:‹ )?High/);
		expect(settings.session_model.value.thinking).toBe('off');
		settings.session_model.select({ model: 'gpt-4o' });
		expect(settings.thinking).toBe('off');
	},
);

test('model choices mark reasoning and distinguish duplicate names by id', async () => {
	const access = await test_models();
	vi.stubEnv('OPENAI_API_KEY', 'sk-test');
	vi.stubEnv('FIREWORKS_API_KEY', 'fw-test');
	const options = await model_options(access);

	const reasoning = access
		.models('openai')
		.find((m) => m.thinking.length)!;

	const option = options.find(
		(o) => o.id === `openai/${reasoning.id}`,
	)!;

	expect(option.label).toBe(reasoning.name);
	expect(option.group).toBe('OpenAI');
	expect(option.marker).toBe('◆');
	expect(option.search).toContain(reasoning.id);
	expect(option.search).toContain('openai');
	expect(model_label(access, 'openai', reasoning.id)).toBe(
		reasoning.name,
	);
	expect(model_label(access, 'openai', 'gone')).toBe('openai/gone');

	const count = new Map<string, number>();

	for (const o of options) {
		const key = o.label.toLowerCase();
		count.set(key, (count.get(key) ?? 0) + 1);
	}

	for (const o of options) {
		const twin = (count.get(o.label.toLowerCase()) ?? 0) > 1;
		expect(!!o.hint).toBe(twin);

		if (o.hint) expect(o.id.endsWith(o.hint)).toBe(true);
	}
});

test.each([48, 120])(
	'/model searches in the composer and switches providers at %i columns',
	async (width) => {
		const access = await test_models();
		vi.stubEnv('OPENAI_API_KEY', 'sk-test');
		vi.stubEnv('FIREWORKS_API_KEY', 'fw-test');
		const settings = new Settings(settings_store(), '/w', access);

		const original = {
			provider: 'openai',
			model: access.models('openai')[0].id,
		};

		settings.session_model.select(original);
		const ui = await render_settings(settings, width, 24, access);
		const keys = ui.mockInput;
		await keys.typeText('/model');
		keys.pressTab();
		await ui.waitForFrame(
			(s) => s.includes('Models ·') && s.includes('OpenAI'),
		);
		await keys.typeText('fireworks');

		const frame = await ui.waitForFrame(
			(s) =>
				s.includes('/model fireworks') && s.includes('Fireworks'),
		);

		expect(frame).toMatch(/› .+Fireworks/);
		expect(settings.session_model.value).toMatchObject(original);
		keys.pressArrow('down');
		keys.pressEnter();
		await ui.waitForFrame((s) => s.includes('Model: fireworks/'));
		expect(settings.session_model.value).toMatchObject({
			provider: 'fireworks',
			model: access.models('fireworks')[1].id,
		});
	},
);

test('/model filters by provider and name; Esc keeps the completed ID without switching', async () => {
	const access = await test_models();
	vi.stubEnv('FIREWORKS_API_KEY', 'fw-test');
	const settings = new Settings(undefined, '/w', access);
	const ui = await render_settings(settings, 120, 24, access);
	const keys = ui.mockInput;
	const first = access.models('fireworks')[0];
	await keys.typeText('/model fireworks ' + first.name);
	await ui.waitForFrame((s) => s.includes('› ' + first.name));
	keys.pressTab();
	const command = '/model fireworks/' + first.id;
	await ui.waitForFrame((s) => s.includes(command));
	keys.pressEscape();
	const frame = await ui.waitForFrame((s) => !s.includes('Models ·'));
	expect(frame).toContain(command);
	expect(settings.model).toBe('');
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('Model: fireworks/'));
	expect(settings.model).toBe(first.id);
});

test('/model groups under provider headings only with two providers', async () => {
	const access = await test_models();
	vi.stubEnv('OPENAI_API_KEY', 'sk-test');

	const ui = await render_settings(
		new Settings(undefined, '/w', access),
		100,
		40,
		access,
	);

	const keys = ui.mockInput;
	const first = access.models('openai')[0];
	await keys.typeText('/model');
	keys.pressEnter();
	const one = await ui.waitForFrame((s) => s.includes(first.name));
	expect(one).not.toMatch(/^\s*│?\s*OpenAI\s*│?\s*$/m);
	expect(one).not.toContain('openai/');
	expect(one).toContain('◆ thinking');
	keys.pressEscape();
	await ui.waitForFrame((s) => !s.includes('◆ thinking'));

	vi.stubEnv('FIREWORKS_API_KEY', 'fw-test');
	await keys.typeText('/model');
	keys.pressEnter();
	await ui.waitForFrame((s) =>
		/^\s*│?\s*(OpenAI|Fireworks)\s*│?\s*$/m.test(s),
	);
	const id = access.models('fireworks')[0].id;
	await keys.typeText(id.slice(-10));

	const filtered = await ui.waitForFrame(
		(s) =>
			/^\s*│?\s*Fireworks\s*│?\s*$/m.test(s) &&
			s.includes(id.slice(-10)),
	);

	expect(filtered).not.toMatch(/^\s*│?\s*OpenAI\s*│?\s*$/m);
});

test.each([48, 120])(
	'F2 saves the session model and thinking for new sessions at %i columns',
	async (width) => {
		const access = await test_models();
		const store = settings_store();
		const settings = new Settings(store, '/w', access);
		const other = new Settings(store, '/other', access);
		const ui = await render_settings(settings, width, 40, access);
		const keys = ui.mockInput;
		keys.pressKey('F2');
		await ui.waitForFrame((s) => s.includes('Settings'));
		await keys.typeText('default');
		await ui.waitForFrame((s) => s.includes('› Save as default'));
		keys.pressEnter();
		await ui.waitForFrame((s) => s.includes('Choose a model'));
		expect(store.getSetting('model')).toBeUndefined();

		const choice = {
			provider: 'openai',
			model: 'test-model',
			thinking: 'high',
		} as const;

		settings.session_model.select(choice);
		expect(store.getSetting('model')).toBeUndefined();
		keys.pressEnter();
		await ui.waitForFrame((s) =>
			s.includes('Default for new sessions'),
		);
		expect(new Settings(store).session_model.value).toEqual(choice);
		expect(other.model).toBe('');
	},
);

test.each([48, 120])(
	'F2 changes Speed for the effective model at %i columns',
	async (width) => {
		const store = settings_store();

		const override = {
			provider: 'anthropic',
			model: 'claude-opus-5-5',
		};

		const settings = new Settings(store, '/w', undefined, override);
		const ui = await render_settings(settings, width, 40);
		const keys = ui.mockInput;
		keys.pressKey('F2');
		await ui.waitForFrame((s) => s.includes('› › Model'));
		keys.pressEnter();
		await ui.waitForFrame((s) => s.includes('Speed'));
		keys.pressArrow('down');

		const frame = await ui.waitForFrame((s) => s.includes('› Speed'));

		expect(frame).toContain('‹ Standard ›');
		expect(frame).toContain('Fast costs more');
		keys.pressArrow('right');
		await ui.waitForFrame((s) => s.includes('‹ Fast ›'));
		const saved = new Settings(store);
		saved.session_model.select(override);
		expect(saved.speed).toBe('fast');
		keys.pressArrow('left');
		await ui.waitForFrame((s) => s.includes('‹ Standard ›'));
		expect(
			settings
				.requests()
				.fast_for?.(override.provider, override.model),
		).toBe(false);
	},
);

test.each([48, 120])(
	'F2 changes thinking for the override without saving it as the default at %i columns',
	async (width) => {
		const store = settings_store();
		const override = { provider: 'local', model: 'reasoner' };
		const saved = { provider: 'saved', model: 'plain' };

		const settings = new Settings(
			store,
			'/w',
			{
				provider_name: (id) => id,
				model: (provider, id) =>
					provider === override.provider && id === override.model
						? { thinking: ['off', 'high'] }
						: undefined,
			},
			override,
		);

		settings.session_model.select(saved);
		const ui = await render_settings(settings, width, 40);
		const keys = ui.mockInput;
		keys.pressKey('F2');
		await ui.waitForFrame((s) => s.includes('› › Model'));
		await keys.typeText('thinking');
		await ui.waitForFrame((s) => s.includes('› Thinking'));
		keys.pressArrow('right');
		await ui.waitForFrame((s) => s.includes('‹ High ›'));
		settings.session_model.save_default();
		expect(new Settings(store).session_model.value).toEqual({
			...saved,
			thinking: 'high',
		});
	},
);

test.each([60, 100])(
	'the header shows the effective model at %i columns',
	async (width) => {
		const access = await test_models();
		vi.stubEnv('OPENAI_API_KEY', 'sk-test');
		const m = access.models('openai')[0];

		const override =
			width === 60 ? { provider: 'openai', model: m.id } : undefined;

		const settings = new Settings(undefined, '/w', access, override);
		settings.set('provider', 'openai');
		settings.set('model', override ? 'saved-other' : m.id);
		const ui = await render_settings(settings, width, 40, access);

		const frame = await ui.waitForFrame((s) =>
			s.includes('SVARNESS'),
		);

		expect(frame).toContain(m.name.slice(0, 20));
		expect(frame).not.toContain(`openai/${m.id}`);
	},
);
