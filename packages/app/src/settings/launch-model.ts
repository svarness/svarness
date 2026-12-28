import { thinking_values } from '@svarness/domain';
import { parse_model_id, type ModelAccess } from '@svarness/model';
import type { LiveLaunch } from '../args.ts';
import type { Settings } from './settings.svelte.ts';

export function list_models(access: ModelAccess): string[] {
	return access
		.providers()
		.flatMap(({ id }) =>
			access.models(id).map((model) => `${id}/${model.id}`),
		)
		.sort();
}

export function apply_launch_model(
	settings: Settings,
	access: ModelAccess,
	{ model, thinking }: Pick<LiveLaunch, 'model' | 'thinking'>,
): void {
	if (model === undefined && thinking === undefined) return;

	const chosen =
		model === undefined ? undefined : parse_model_id(model.trim());

	if (model !== undefined && !chosen)
		throw new Error('--model expects provider/model.');

	const active = chosen ?? settings.session_model.effective();

	const info = access.model(active.provider, active.model);

	if (
		chosen &&
		(!info ||
			!access.providers().some((p) => p.id === chosen.provider))
	)
		throw new Error(
			`Unknown --model ${model}. Use --list-models to see available IDs.`,
		);

	if (thinking !== undefined) {
		const levels: readonly string[] =
			info?.thinking ?? thinking_values;

		const supported = levels.length ? levels : ['off'];

		if (!supported.includes(thinking))
			throw new Error(
				`Unsupported --thinking ${thinking} for ${active.provider}/${active.model}. Choose ${supported.join(', ')}.`,
			);
	}

	settings.session_model.select({
		...chosen,
		thinking: thinking ?? settings.session_model.value.thinking,
	});
}
