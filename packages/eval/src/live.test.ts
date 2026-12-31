import { create_workspace_tools } from '@svarness/local';
import {
	ConfigurationError,
	create_live_model,
	open_model_access,
} from '@svarness/model';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { live_sources } from './live.ts';
import { eval_workspace } from './test/repo.ts';

const { scratch } = await eval_workspace();

test('eval and chat sharing provider access keep their own model choices', async () => {
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	vi.stubEnv('XDG_CONFIG_HOME', scratch);
	vi.stubEnv('OPENAI_API_KEY', 'offline');
	const access = await open_model_access();
	onTestFinished(() => access.close());
	const [saved, override] = access.models('openai');
	const spec = `openai/${saved.id}`;
	const chat_spec = `openai/${override.id}`;
	vi.stubEnv('SVARNESS_MODEL', chat_spec);

	access.stream = (model) => {
		throw new ConfigurationError(
			`offline: ${model.provider}/${model.id}`,
		);
	};

	const chat = create_live_model(
		undefined,
		() => ({ provider: saved.provider, model: saved.id }),
		Promise.resolve(access),
	);

	const [source] = await live_sources([spec], undefined, access);
	expect(process.env.SVARNESS_MODEL).toBe(chat_spec);
	const model = source.create(await create_workspace_tools(scratch));

	const input = {
		messages: [{ role: 'user' as const, text: 'hi' }],
		signal: new AbortController().signal,
		on_event() {},
	};

	await expect(model.reply(input)).rejects.toEqual(
		new ConfigurationError(`offline: ${spec}`),
	);
	await expect(chat.reply(input)).rejects.toEqual(
		new ConfigurationError(`offline: ${chat_spec}`),
	);
});
