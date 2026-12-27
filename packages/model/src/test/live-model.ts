import {
	scripted_provider,
	type ScriptedResponseStep,
} from '@svarness/ai/testing';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { onTestFinished, vi } from 'vite-plus/test';
import { open_model_access } from '../access/index.ts';
import { create_live_model } from '../index.ts';

export async function scripted_model(
	responses: ScriptedResponseStep[],
	read?: Parameters<typeof create_live_model>[5],
) {
	vi.stubEnv('SVARNESS_MODEL', undefined);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});

	const dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-model-'),
	);

	onTestFinished(() => dir.remove());

	const access = await open_model_access({
		auth_path: join(dir.path, 'svarness', 'auth.json'),
	});

	onTestFinished(() => access.close());

	const scripted = scripted_provider({
		provider: 'fake',
		models: [{ id: 'plain', reasoning: false }],
	});

	scripted.set_responses(responses);
	access.register(scripted.provider);

	const { provider, id } = scripted.get_model();

	return create_live_model(
		undefined,
		() => ({ provider, model: id }),
		Promise.resolve(access),
		undefined,
		undefined,
		read,
	);
}
