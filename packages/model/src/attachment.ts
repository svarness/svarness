import {
	responses_api,
	type Model,
	type SimpleStreamOptions,
} from '@svarness/ai';
import type { TurnAttachment } from '@svarness/domain';
import type { Selection } from './access/index.ts';
import { ConfigurationError } from './protocol.ts';
import { request_reasoning_summary } from './reasoning-summary.ts';

export function attachment_options(
	chosen: Model,
	attachment: TurnAttachment,
	active: () => Selection,
): SimpleStreamOptions {
	function check_destination(model: Model) {
		const current = active();

		if (
			model.id !== attachment.model ||
			model.provider !== attachment.provider ||
			current.model !== model.id ||
			current.provider !== model.provider
		)
			throw new ConfigurationError(
				'The attachment destination changed.',
			);

		if (!responses_api(model.api))
			throw new ConfigurationError(
				'This API cannot send attachment parts.',
			);
	}

	check_destination(chosen);

	return {
		cacheRetention: 'none',
		onPayload(payload, model) {
			check_destination(model);

			return request_reasoning_summary(payload);
		},
	};
}
