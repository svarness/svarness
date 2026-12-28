import type { Api, Model, SimpleStreamOptions } from '@svarness/ai';
import * as v from 'valibot';
import type { Selection } from './access/index.ts';
import {
	ConfigurationError,
	type RequestAttachment,
} from './protocol.ts';
import { request_reasoning_summary } from './reasoning-summary.ts';

const responses_request = v.object({
	model: v.string(),
	input: v.array(v.unknown()),
});

const user_message = v.object({
	role: v.literal('user'),
	content: v.optional(v.unknown()),
});

export function attachment_options(
	chosen: Model<Api>,
	attachment: RequestAttachment,
	active: () => Selection,
): SimpleStreamOptions {
	function check_destination(model: Model<Api>) {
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

		if (!model.api.endsWith('-responses'))
			throw new ConfigurationError(
				'This API cannot send attachment parts.',
			);
	}

	check_destination(chosen);

	return {
		cacheRetention: 'none',
		onPayload(payload, model) {
			check_destination(model);
			const body = request_reasoning_summary(payload) ?? payload;

			const request = v.is(responses_request, body)
				? body
				: undefined;

			const user = request?.input.filter((item) =>
				v.is(user_message, item),
			)[attachment.user];

			if (
				request?.model !== attachment.model ||
				!user ||
				!v.is(v.array(v.unknown()), user.content)
			)
				throw new ConfigurationError(
					'Cannot attach content to this request.',
				);

			const content = [...user.content, attachment.part];

			return {
				...request,
				input: request.input.map((item) =>
					item === user ? { ...user, content } : item,
				),
			};
		},
	};
}
