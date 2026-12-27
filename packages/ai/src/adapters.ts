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

type Adapter = {
	load: () => Promise<StreamFunction>;
	signatures?: {
		thinking: 'opaque' | 'responses' | 'completions';
		text?: true;
		toolCall?: true;
	};
};

// Looking up replay metadata must not load an SDK or require credentials.
export function adapter_for(api: Api): Adapter | undefined {
	switch (api) {
		case 'anthropic-messages':
			return {
				load: async () => (await import('./anthropic.ts')).anthropic,
				signatures: { thinking: 'opaque' },
			};
		case 'openai-completions':
			return {
				load: async () =>
					(await import('./completions.ts')).completions,
				signatures: { thinking: 'completions' },
			};
		case 'openai-responses':
		case 'azure-openai-responses':
		case 'openai-codex-responses':
			return {
				load: async () => (await import('./responses.ts')).responses,
				signatures: { thinking: 'responses' },
			};
		case 'google-generative-ai':
		case 'google-vertex':
			return {
				load: async () => (await import('./google.ts')).google,
				signatures: {
					thinking: 'opaque',
					text: true,
					toolCall: true,
				},
			};
		case 'bedrock-converse-stream':
			return {
				load: async () =>
					(
						await load_optional(
							'@aws-sdk/client-bedrock-runtime',
							() => import('./bedrock.ts'),
						)
					).bedrock,
				signatures: { thinking: 'opaque' },
			};
		case 'mistral-conversations':
			return {
				load: async () => (await import('./mistral.ts')).mistral,
			};
		case 'pi-messages':
			return {
				load: async () => (await import('./radius.ts')).radius,
				signatures: { thinking: 'opaque', text: true },
			};
	}
}
