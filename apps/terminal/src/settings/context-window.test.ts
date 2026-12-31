import { Settings } from '@svarness/app/settings/settings.svelte';
import { expect, test } from 'vite-plus/test';
import { render_settings, settings_store } from '../test/settings.ts';

const astra = { provider: 'openai-codex', model: 'gpt-6.3-astra' };

test('F2 edits the active model window', async () => {
	const store = settings_store();
	const settings = new Settings(store, '/w', undefined, astra);
	const ui = await render_settings(settings, 84, 24);
	const keys = ui.mockInput;
	keys.pressKey('F2');
	await ui.waitForFrame((s) => s.includes('› › Model'));
	await keys.typeText('window');
	await ui.waitForFrame((s) => /› Context window +872000/.test(s));
	keys.pressEnter();
	await ui.waitForFrame((s) => s.includes('Enter save'));

	for (let i = 0; i < 6; i++) keys.pressBackspace();
	await keys.typeText('500000');
	keys.pressEnter();
	await ui.waitForFrame((s) => /› Context window +500000/.test(s));
	const restored = new Settings(store);
	restored.session_model.select(astra);
	expect(restored.context_window).toBe('500000');
	expect(
		restored.windows.for_model('openai', astra.model),
	).toBeUndefined();
	expect(
		restored.windows.for_model(astra.provider, 'gpt-6.2-astra'),
	).toBeUndefined();
	restored.set('context_window', '');
	expect(restored.context_window).toBe('872000');
});

test('invalid windows leave the selected model budget intact', () => {
	const settings = new Settings();
	expect(() => settings.set('context_window', '1')).toThrow('/model');
	settings.session_model.select(astra);

	for (const value of ['0', '-5', '1.5', '872001', 'NaN'])
		expect(() => settings.set('context_window', value)).toThrow();
	expect(settings.context_window).toBe('872000');
});
