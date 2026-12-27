import type { Api, Context, Model } from '@svarness/ai';
import type { ChatModel, SideRecorder } from '@svarness/domain';
import type { ModelAccess } from './access/index.ts';
import { summarize_turns } from './compaction.ts';
import {
	clean_name,
	max_name_tokens,
	naming_context,
	naming_prompt,
	naming_request,
} from './name.ts';
import { consume_stream } from './protocol.ts';
import {
	failed_request,
	finished_request,
} from './request/events.ts';
import {
	clean_suggestion,
	max_suggestion_tokens,
	suggestion_context,
	suggestion_prompt,
	suggestion_request,
} from './suggest.ts';

export async function side_request(
	models: Pick<ModelAccess, 'stream'>,
	chosen: Model<Api>,
	context: Context,
	options: {
		signal: AbortSignal;
		max_tokens: number;
		record?: SideRecorder;
	},
): Promise<string> {
	const started_at = Date.now();
	let text = '';

	try {
		const message = await consume_stream(
			models.stream(chosen, context, {
				signal: options.signal,
				maxTokens: options.max_tokens,
			}),
			options.signal,
			(delta) => {
				text += delta;
			},
		);

		const { type: _, ...record } = finished_request(
			{ ...message, context_window: chosen.contextWindow },
			started_at,
		);

		options.record?.(record);
	} catch (error) {
		const { type: _, ...record } = failed_request(
			started_at,
			options.signal.aborted,
		);

		options.record?.(record);

		throw error;
	}

	return text;
}

const side_context = (system: string, content: string): Context => ({
	systemPrompt: system,
	messages: [{ role: 'user', content, timestamp: Date.now() }],
});

export function side_methods(
	resolve: () => Promise<{
		models: Pick<ModelAccess, 'stream'>;
		chosen: Model<Api>;
	}>,
	suggesting?: () => boolean,
): Pick<ChatModel, 'suggest' | 'name' | 'summarize'> {
	return {
		async summarize(input) {
			const { models, chosen } = await resolve();

			input.signal.throwIfAborted();

			return summarize_turns(models, chosen, input);
		},
		async suggest({ messages, signal, record }) {
			if (suggesting && !suggesting()) return undefined;
			const context = suggestion_context(messages);

			if (!context) return undefined;
			const { models, chosen } = await resolve();

			signal.throwIfAborted();

			const text = await side_request(
				models,
				chosen,
				side_context(suggestion_prompt, suggestion_request(context)),
				{ signal, max_tokens: max_suggestion_tokens, record },
			);

			return clean_suggestion(text);
		},
		async name({ messages, signal, record }) {
			const context = naming_context(messages);

			if (!context) return undefined;
			const { models, chosen } = await resolve();

			signal.throwIfAborted();

			const text = await side_request(
				models,
				chosen,
				side_context(naming_prompt, naming_request(context)),
				{ signal, max_tokens: max_name_tokens, record },
			);

			return clean_name(text) || undefined;
		},
	};
}
