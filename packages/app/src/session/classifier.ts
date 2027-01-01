import type { Conversation } from '@svarness/core';
import type { Classify } from '@svarness/domain';
import { parse_model_id, type ModelAccess } from '@svarness/model';
import type { Settings } from '../settings/settings.svelte.ts';

/** Bind side requests to the originating session, including child agents. */
export function session_classifier(
	{
		access,
		settings,
		chat,
	}: {
		access: Pick<ModelAccess, 'classify'>;
		settings: Pick<Settings, 'classifier' | 'requests'>;
		chat: Conversation;
	},
	id: string | undefined,
	lifetime: AbortSignal,
	on_request?: () => void,
): Classify | undefined {
	if (!settings.classifier || lifetime.aborted) return;

	const record = chat.side.recorder('classifier', id);
	return async ({ state, questions, signal }) => {
		const selection = parse_model_id(settings.classifier);
		if (!selection) return;

		return access.classify(
			selection,
			{ state, questions },
			{
				signal:
					signal && signal !== lifetime
						? AbortSignal.any([lifetime, signal])
						: lifetime,
				settings: settings.requests(),
				record(request) {
					record(request);
					on_request?.();
				},
			},
		);
	};
}
