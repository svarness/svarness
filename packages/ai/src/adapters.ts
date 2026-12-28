import { load_optional } from './optional.ts';
import type {
	Api,
	AssistantMessage,
	Context,
	Emit,
	Model,
	SimpleStreamOptions,
} from './types.ts';

/** One chat adapter: convert a request, stream it and return the reply. */
export type StreamFunction = (
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
) => Promise<AssistantMessage>;

export function responses_api(api: Api) {
	return (
		api === 'openai-responses' ||
		api === 'azure-openai-responses' ||
		api === 'openai-codex-responses'
	);
}

// Dynamic imports are cached by Node. A missing optional SDK only affects
// the adapter that requested it.
export async function chat_adapter(
	api: Api,
): Promise<StreamFunction | undefined> {
	if (responses_api(api))
		return (await import('./responses.ts')).responses;

	switch (api) {
		case 'anthropic-messages':
			return (await import('./anthropic.ts')).anthropic;
		case 'openai-completions':
			return (await import('./completions.ts')).completions;
		case 'google-generative-ai':
		case 'google-vertex':
			return (await import('./google.ts')).google;
		case 'bedrock-converse-stream':
			return (
				await load_optional(
					'@aws-sdk/client-bedrock-runtime',
					() => import('./bedrock.ts'),
				)
			).bedrock;
		case 'mistral-conversations':
			return (await import('./mistral.ts')).mistral;
		case 'pi-messages':
			return (await import('./radius.ts')).radius;
	}
}
