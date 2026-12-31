import type { ChatModel } from '@svarness/domain';
import { until } from '@svarness/domain/testing';
import { env_selection, type Selection } from '@svarness/model';
import { expect, test } from 'vite-plus/test';
import { SessionModel } from '../settings/session-model.svelte.ts';
import { child_models } from './team-models.ts';

const model: ChatModel = { async reply() {} };

function make(override?: SessionModel['override']) {
	const opened: (() => Selection)[] = [];

	const session_model = new SessionModel(undefined, override);
	session_model.select({
		provider: 'openai',
		model: 'small',
		thinking: 'low',
	});

	const models = child_models(
		(selection) => {
			opened.push(selection);

			return model;
		},
		{ session_model },
		{
			configured: async () => [
				{ provider: 'openai', source: 'stored', type: 'api_key' },
			],
			model: (provider, id) =>
				(provider === 'openai' && ['big', 'org/big'].includes(id)) ||
				(provider === 'other' && id === 'x')
					? { provider, id, name: id, thinking: [] }
					: undefined,
		},
	);

	return { models, opened, session_model };
}

test('agents keep their inherited or explicit model and thinking after a coordinator switch', async () => {
	const { models, opened, session_model } = make();

	await until(() => models.choices().providers.includes('openai'));
	models.model_for({ name: 'a' });
	models.model_for({
		name: 'b',
		model: 'openai/big',
		thinking: 'high',
	});
	models.model_for({ name: 'c', model: 'big' });
	session_model.select({
		provider: 'other',
		model: 'x',
		thinking: 'high',
	});
	expect(opened.map((read) => read())).toEqual([
		{ provider: 'openai', model: 'small', thinking: 'low' },
		{ provider: 'openai', model: 'big', thinking: 'high' },
		{ provider: 'openai', model: 'big', thinking: 'low' },
	]);
});

test('the override is advertised, inherited, recorded and opened even for an explicit child model', async () => {
	const override = env_selection('openai/org/big')!;
	const { models, opened, session_model } = make(override);
	session_model.select({ provider: 'other', model: 'x' });
	await until(() => models.choices().providers.includes('openai'));
	expect(models.choices()).toMatchObject(override);
	const inherited = models.model_for({ name: 'a' });

	const explicit = models.model_for({
		name: 'b',
		model: 'big',
		thinking: 'high',
	});

	const expected = [
		{ ...override, thinking: 'low' },
		{ ...override, thinking: 'high' },
	];

	expect([inherited.selection, explicit.selection]).toEqual(expected);
	expect(opened.map((read) => read())).toEqual(expected);
	expect(session_model.value.model).toBe('x');
});

test('a slash can belong to the model ID on the first signed-in provider', async () => {
	const { models, session_model } = make();
	session_model.select({ provider: '' });
	await until(() => models.choices().providers.includes('openai'));

	expect(
		models.model_for({ name: 'a', model: 'org/big' }).selection,
	).toMatchObject({ provider: 'openai', model: 'org/big' });
});

test('only signed-in providers, known models and levels are accepted', async () => {
	const { models } = make();

	await until(() => models.choices().providers.includes('openai'));
	expect(() =>
		models.model_for({ name: 'a', model: 'other/x' }),
	).toThrow('not signed in to other');
	expect(() =>
		models.model_for({ name: 'a', model: 'nope' }),
	).toThrow('No model nope');
	expect(() =>
		models.model_for({ name: 'a', model: ' openai/big ' }),
	).toThrow('No model');
	expect(() =>
		models.model_for({ name: 'a', thinking: 'lots' }),
	).toThrow('No thinking level lots');
});
