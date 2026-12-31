import { temp_folder } from '@svarness/domain/testing';
import { open_model_access } from '@svarness/model';
import { open_settings } from '@svarness/store';
import { join } from 'node:path';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { test_stores } from '../test/stores.ts';
import { apply_launch_model, list_models } from './launch-model.ts';
import { Settings } from './settings.svelte.ts';

async function catalogue() {
	const dir = temp_folder('svarness-launch-');

	const access = await open_model_access({
		auth_path: join(dir, 'auth.json'),
	});

	onTestFinished(() => access.close());

	return access;
}

test('listed IDs can select a nested model after resume, without changing defaults', async () => {
	const access = await catalogue();
	const ids = list_models(access);
	const model = ids.find((id) => /^openrouter\/.+\//.test(id))!;
	expect(ids).toContain(`openai/${access.models('openai')[0].id}`);
	expect(ids).toEqual(ids.toSorted());

	const { history } = test_stores();
	const settings = new Settings(
		open_settings(':memory:'),
		'/w',
		access,
	);
	const session = settings.session_model;
	const defaults = session.value;
	session.enter(history, '/w', 'one');
	apply_launch_model(settings, access, {});
	expect(history.selection.load('/w', 'one')).toBeUndefined();

	session.select({ thinking: 'low' });
	session.enter(history, '/w', 'one', true);
	apply_launch_model(settings, access, { model });
	session.enter(history, '/w', 'new');
	expect(session.value).toEqual(defaults);
	session.enter(history, '/w', 'one', true);
	expect(session.value).toEqual({
		provider: 'openrouter',
		model: model.slice('openrouter/'.length),
		thinking: 'low',
	});
});

test('validate both flags before saving and check thinking against the effective model', async () => {
	const access = await catalogue();
	const { history } = test_stores();
	const settings = new Settings(
		open_settings(':memory:'),
		'/w',
		access,
	);
	const models = access.models('openai');
	const plain = models.find((m) => !m.thinking.length)!;
	const model = `openai/${plain.id}`;

	const reasoner = models.find((m) => m.thinking.includes('high'))!;

	const apply = (flags: Parameters<typeof apply_launch_model>[2]) =>
		apply_launch_model(settings, access, flags);

	settings.session_model.enter(history, '/w', 'one');
	expect(() => apply({ model: plain.id })).toThrow('provider/model');
	expect(() => apply({ model: 'openai/no-such-model' })).toThrow(
		'--model',
	);
	expect(() => apply({ model, thinking: 'high' })).toThrow(
		'--thinking',
	);
	expect(history.selection.load('/w', 'one')).toBeUndefined();
	expect(settings.model).toBe('');

	apply({ model, thinking: 'off' });
	expect(() => apply({ thinking: 'high' })).toThrow('--thinking');
	apply({ model: `openai/${reasoner.id}` });
	apply({ thinking: 'high' });
	expect(history.selection.load('/w', 'one')).toEqual({
		provider: 'openai',
		model: reasoner.id,
		thinking: 'high',
	});
});

test('thinking alone can precede a model choice but must suit an environment override', async () => {
	const access = await catalogue();
	const settings = new Settings();
	apply_launch_model(settings, access, { thinking: 'high' });
	expect(settings.thinking).toBe('high');

	const model = access
		.models('openai')
		.find((m) => !m.thinking.length)!;

	const overridden = new Settings(undefined, '/w', access, {
		provider: model.provider,
		model: model.id,
	});

	expect(() =>
		apply_launch_model(overridden, access, { thinking: 'high' }),
	).toThrow('--thinking');
});
