import { is_string } from './wire-values.ts';
/**
 * Fake provider for tests.
 *
 * Replies come from a queue of scripted steps (`set_responses` /
 * `append_responses`), so host tests can pin reply content, ordering, deltas,
 * tool calls and usage without any network access. Usage is estimated locally
 * from prompt and reply text; prices come from the model's cost rates through
 * the shared `set_usage` helper.
 *
 */
import { make_stream } from './stream.ts';
import type {
	Api,
	AssistantMessage,
	AssistantStream,
	Context,
	Emit,
	ImageContent,
	Message,
	Model,
	ModelCostRates,
	ModelInputLimits,
	ModelInputModality,
	Provider,
	ProviderId,
	SimpleStreamOptions,
	TextContent,
	ThinkingContent,
	ToolCall,
	Usage,
} from './types.ts';
import { set_usage } from './wire.ts';

const default_api: Api = 'scripted';
const default_provider: ProviderId = 'scripted';
const default_model_id = 'scripted-1';
const default_model_name = 'Scripted Model';
const default_base_url = 'http://localhost:0';
const default_min_token_size = 3;
const default_max_token_size = 5;
const default_context_window = 128_000;
const default_max_tokens = 16_384;
const default_input: ModelInputModality[] = ['text', 'image'];

const zero_cost: ModelCostRates = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
};

const chars_per_token = 4;
const aborted_message = 'Request was aborted';

let created_ids = 0;

/** A model a scripted provider lists. Missing fields fall back to scripted defaults. */
export interface ScriptedModelDefinition {
	id: string;
	name?: string;
	reasoning?: boolean;
	input?: ModelInputModality[];
	inputLimits?: ModelInputLimits;
	cost?: ModelCostRates;
	contextWindow?: number;
	maxTokens?: number;
	rank?: number;
	label?: string;
}

export type ScriptedContentBlock =
	| TextContent
	| ThinkingContent
	| ToolCall;

/** Counters a scripted response factory may read. */
export interface ScriptedProviderState {
	call_count: number;
}

/**
 * A scripted reply: a message, or a function called at request time with the
 * request's context, options, provider state and model.
 */
export type ScriptedResponseFactory = (
	context: Context,
	options: SimpleStreamOptions,
	state: ScriptedProviderState,
	model: Model,
) => AssistantMessage | Promise<AssistantMessage>;

export type ScriptedResponseStep =
	| AssistantMessage
	| ScriptedResponseFactory;

export interface ScriptedProviderOptions {
	api?: Api;
	provider?: ProviderId;
	/** Listed models; defaults to one text-and-image model named Scripted Model. */
	models?: ScriptedModelDefinition[];
	/** Delay deltas to this rate, for UI timing tests. Unset streams at once. */
	tokens_per_second?: number;
	/** Character chunk size range, in tokens of four characters. */
	token_size?: { min?: number; max?: number };
}

export interface ScriptedProviderHandle {
	provider: Provider;
	api: Api;
	models: [Model, ...Model[]];
	get_model(requested_model_id?: string): Model;
	state: ScriptedProviderState;
	set_responses: (responses: ScriptedResponseStep[]) => void;
	append_responses: (responses: ScriptedResponseStep[]) => void;
	get_pending_response_count: () => number;
}

interface ScriptedStreamSettings {
	min_token_size: number;
	max_token_size: number;
	tokens_per_second: number;
}

function next_id(prefix: string): string {
	created_ids += 1;

	return `${prefix}:${Date.now()}:${created_ids}:${Math.random().toString(36).slice(2)}`;
}

function zero_usage(): Usage {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			total: 0,
		},
	};
}

export function scripted_text(text: string): TextContent {
	return { type: 'text', text };
}

export function scripted_thinking(thinking: string): ThinkingContent {
	return { type: 'thinking', thinking };
}

export function scripted_tool_call(
	name: string,
	arguments_: ToolCall['arguments'],
	options: { id?: string } = {},
): ToolCall {
	return {
		type: 'toolCall',
		id: options.id ?? next_id('tool'),
		name,
		arguments: arguments_,
	};
}

export function scripted_assistant_message(
	content: string | ScriptedContentBlock | ScriptedContentBlock[],
	options: {
		stopReason?: AssistantMessage['stopReason'];
		errorMessage?: string;
		responseId?: string;
		timestamp?: number;
	} = {},
): AssistantMessage {
	const blocks: ScriptedContentBlock[] = is_string(content)
		? [scripted_text(content)]
		: Array.isArray(content)
			? content
			: [content];

	return {
		role: 'assistant',
		content: blocks,
		api: default_api,
		provider: default_provider,
		model: default_model_id,
		usage: zero_usage(),
		...options,
		stopReason: options.stopReason ?? 'stop',
		timestamp: options.timestamp ?? Date.now(),
	};
}

/** Text of one block, with images reduced to a stable placeholder. */
function block_text(content: TextContent | ImageContent): string {
	return content.type === 'text'
		? content.text
		: `[image:${content.mimeType}:${content.data.length}]`;
}

/** Text of a message as a model would read it, used only to size the prompt. */
function message_text(message: Message): string {
	if (message.role === 'system') {
		return is_string(message.content)
			? message.content
			: message.content.map(block_text).join('\n');
	}

	if (message.role === 'user') {
		return is_string(message.content)
			? message.content
			: message.content.map(block_text).join('\n');
	}

	if (message.role === 'assistant') {
		return message.content
			.map((block) =>
				block.type === 'text'
					? block.text
					: block.type === 'thinking'
						? block.thinking
						: `${block.name}:${JSON.stringify(block.arguments)}`,
			)
			.join('\n');
	}

	return [
		message.toolName,
		...message.content.map((block) => block_text(block)),
	].join('\n');
}

function estimate_tokens(text: string): number {
	return estimate_chars(text.length);
}

function estimate_chars(chars: number): number {
	return Math.ceil(chars / chars_per_token);
}

/** Length of the prompt text that joins `parts` with blank lines. */
function joined_length(parts: readonly string[]): number {
	let length = parts.length > 0 ? (parts.length - 1) * 2 : 0;

	for (const part of parts) length += part.length;

	return length;
}

/**
 * Characters shared by two prompts. Whole equal messages count first, then
 * characters of the first message that differs.
 */
function shared_prefix_chars(
	previous: readonly string[],
	current: readonly string[],
): number {
	let matched = 0;

	while (
		matched < previous.length &&
		matched < current.length &&
		previous[matched] === current[matched]
	)
		matched++;

	const rest = (parts: readonly string[]) =>
		matched === parts.length
			? ''
			: (matched > 0 ? '\n\n' : '') +
				parts.slice(matched).join('\n\n');

	const before = rest(previous);
	const after = rest(current);
	let index = 0;

	while (
		index < before.length &&
		index < after.length &&
		before[index] === after[index]
	)
		index++;

	return joined_length(previous.slice(0, matched)) + index;
}

/**
 * Split text into chunks of `token_size * 4` characters, keeping surrogate
 * pairs whole so a consumer never receives half an emoji.
 */
function chunk_text(
	text: string,
	settings: ScriptedStreamSettings,
): string[] {
	const chunks: string[] = [];
	let index = 0;

	while (index < text.length) {
		const size =
			settings.min_token_size +
			Math.floor(
				Math.random() *
					(settings.max_token_size - settings.min_token_size + 1),
			);

		let end = index + Math.max(1, size * chars_per_token);
		const last = text.charCodeAt(end - 1);

		if (end < text.length && last >= 0xd800 && last <= 0xdbff)
			end += 1;

		chunks.push(text.slice(index, end));
		index = end;
	}

	return chunks.length > 0 ? chunks : [''];
}

/** Wait long enough for one chunk at the configured rate; otherwise yield. */
function pause(
	chunk: string,
	tokens_per_second: number,
): Promise<void> {
	if (!(tokens_per_second > 0))
		return new Promise((resolve) => queueMicrotask(resolve));

	const delay = (estimate_tokens(chunk) / tokens_per_second) * 1000;

	return new Promise((resolve) => setTimeout(resolve, delay));
}

/**
 * Stamp a scripted message with the request's provider, api and model, so a
 * reply queued once can be streamed by any scripted model.
 */
function for_request(
	message: AssistantMessage,
	request_model: Model,
): AssistantMessage {
	const cloned: AssistantMessage = structuredClone(message);

	return {
		...cloned,
		api: request_model.api,
		provider: request_model.provider,
		model: request_model.id,
		timestamp: cloned.timestamp ?? Date.now(),
		usage: cloned.usage ?? zero_usage(),
	};
}

function error_message(
	cause: unknown,
	request_model: Model,
): AssistantMessage {
	return {
		role: 'assistant',
		content: [],
		api: request_model.api,
		provider: request_model.provider,
		model: request_model.id,
		usage: zero_usage(),
		stopReason: 'error',
		errorMessage:
			cause instanceof Error ? cause.message : String(cause),
		timestamp: Date.now(),
	};
}

function reply_text(message: AssistantMessage): string {
	return message.content
		.map((block) =>
			block.type === 'text'
				? block.text
				: block.type === 'thinking'
					? block.thinking
					: `${block.name}:${JSON.stringify(block.arguments)}`,
		)
		.join('\n');
}

/**
 * Estimate usage from the prompt and reply text. With a session id and cache
 * retention the prompt is cached, so input moves to cacheRead/cacheWrite the
 * way a real prompt cache reports it.
 */
function with_usage_estimate(
	message: AssistantMessage,
	context: Context,
	options: SimpleStreamOptions,
	prompt_cache: Map<string, string[]>,
	request_model: Model,
): AssistantMessage {
	const prompt = context.messages.map(
		(message) => `${message.role}:${message_text(message)}`,
	);

	const prompt_tokens = estimate_chars(joined_length(prompt));
	const output = estimate_tokens(reply_text(message));
	let input = prompt_tokens;
	let cache_read = 0;
	let cache_write = 0;
	const session_id = options.sessionId;

	if (session_id && options.cacheRetention !== 'none') {
		const previous = prompt_cache.get(session_id);

		if (previous) {
			cache_read = estimate_chars(
				shared_prefix_chars(previous, prompt),
			);
			cache_write = Math.max(0, prompt_tokens - cache_read);
		} else {
			cache_write = prompt_tokens;
		}

		input = 0;
		prompt_cache.set(session_id, prompt);
	}

	set_usage(message, request_model, {
		input,
		output,
		cacheRead: cache_read,
		cacheWrite: cache_write,
	});

	return message;
}

function aborted_reply(partial: AssistantMessage): AssistantMessage {
	return {
		...partial,
		content: [...partial.content],
		stopReason: 'aborted',
		errorMessage: aborted_message,
		timestamp: Date.now(),
	};
}

/**
 * Emit the reply's content as deltas and return its final message. `start`,
 * `done` and `error` belong to make_stream, so this only reports content.
 */
async function stream_message(
	message: AssistantMessage,
	emit: Emit,
	options: SimpleStreamOptions,
	settings: ScriptedStreamSettings,
): Promise<AssistantMessage> {
	const signal = options.signal;

	const partial: AssistantMessage = {
		...message,
		content: [],
		stopReason: 'pending',
	};

	if (signal?.aborted) return aborted_reply(partial);

	for (let index = 0; index < message.content.length; index++) {
		if (signal?.aborted) return aborted_reply(partial);

		const block = message.content[index];

		if (block.type === 'thinking') {
			const running: ThinkingContent = {
				type: 'thinking',
				thinking: '',
			};

			partial.content = [...partial.content, running];

			for (const chunk of chunk_text(block.thinking, settings)) {
				await pause(chunk, settings.tokens_per_second);

				if (signal?.aborted) return aborted_reply(partial);

				running.thinking += chunk;
				emit({
					type: 'thinking_delta',
					contentIndex: index,
					delta: chunk,
				});
			}

			emit({
				type: 'thinking_end',
				contentIndex: index,
				content: block.thinking,
			});
			continue;
		}

		if (block.type === 'text') {
			const running: TextContent = { type: 'text', text: '' };

			partial.content = [...partial.content, running];

			for (const chunk of chunk_text(block.text, settings)) {
				await pause(chunk, settings.tokens_per_second);

				if (signal?.aborted) return aborted_reply(partial);

				running.text += chunk;
				emit({
					type: 'text_delta',
					contentIndex: index,
					delta: chunk,
				});
			}

			continue;
		}

		const running: ToolCall = {
			type: 'toolCall',
			id: block.id,
			name: block.name,
			arguments: {},
		};

		partial.content = [...partial.content, running];

		for (const chunk of chunk_text(
			JSON.stringify(block.arguments),
			settings,
		)) {
			await pause(chunk, settings.tokens_per_second);

			if (signal?.aborted) return aborted_reply(partial);

			running.arguments = { ...block.arguments };
			emit({
				type: 'toolcall_delta',
				contentIndex: index,
				delta: chunk,
			});
		}

		running.arguments = block.arguments;
	}

	if (message.stopReason === 'pending')
		throw new Error('Scripted response ended without a stop reason');

	return signal?.aborted ? aborted_reply(partial) : message;
}

function model_from_definition(
	definition: ScriptedModelDefinition,
	api: Api,
	provider: ProviderId,
): Model {
	return {
		...definition,
		name: definition.name ?? definition.id,
		api,
		provider,
		baseUrl: default_base_url,
		reasoning: definition.reasoning ?? false,
		input: definition.input ?? [...default_input],
		cost: definition.cost ?? { ...zero_cost },
		contextWindow: definition.contextWindow ?? default_context_window,
		maxTokens: definition.maxTokens ?? default_max_tokens,
	};
}

function build_models(
	definitions: readonly ScriptedModelDefinition[],
	api: Api,
	provider: ProviderId,
): [Model, ...Model[]] {
	const listed = (
		definitions.length
			? definitions
			: [{ id: default_model_id, name: default_model_name }]
	).map((definition) =>
		model_from_definition(definition, api, provider),
	);

	const [first, ...rest] = listed;

	if (!first)
		throw new Error('A scripted provider needs at least one model');

	return [first, ...rest];
}

function stream_settings(
	options: ScriptedProviderOptions,
): ScriptedStreamSettings {
	const min = Math.max(
		1,
		Math.min(
			options.token_size?.min ?? default_min_token_size,
			options.token_size?.max ?? default_max_token_size,
		),
	);

	return {
		min_token_size: min,
		max_token_size: Math.max(
			min,
			options.token_size?.max ?? default_max_token_size,
		),
		tokens_per_second: options.tokens_per_second ?? 0,
	};
}

/**
 * A provider that answers from a scripted queue instead of a network.
 *
 * ```ts
 * const scripted = scripted_provider();
 * const models = builtin_models();
 * models.set_provider(scripted.provider);
 * scripted.set_responses([scripted_assistant_message('hi')]);
 * ```
 */
export function scripted_provider(
	options: ScriptedProviderOptions = {},
): ScriptedProviderHandle {
	const api = options.api ?? default_api;
	const provider_id = options.provider ?? default_provider;
	const settings = stream_settings(options);
	const models = build_models(options.models ?? [], api, provider_id);
	const state: ScriptedProviderState = { call_count: 0 };
	const prompt_cache = new Map<string, string[]>();
	let pending: ScriptedResponseStep[] = [];

	async function respond(
		step: ScriptedResponseStep | undefined,
		request_model: Model,
		context: Context,
		stream_options: SimpleStreamOptions,
		emit: Emit,
	): Promise<AssistantMessage> {
		try {
			if (!step)
				return with_usage_estimate(
					error_message(
						new Error('No more scripted responses queued'),
						request_model,
					),
					context,
					stream_options,
					prompt_cache,
					request_model,
				);

			const scripted = !('role' in step)
				? await step(context, stream_options, state, request_model)
				: step;

			const message = with_usage_estimate(
				for_request(scripted, request_model),
				context,
				stream_options,
				prompt_cache,
				request_model,
			);

			return await stream_message(
				message,
				emit,
				stream_options,
				settings,
			);
		} catch (error) {
			return error_message(error, request_model);
		}
	}

	function stream_simple(
		request_model: Model,
		context: Context,
		stream_options: SimpleStreamOptions = {},
	): AssistantStream {
		state.call_count += 1;
		const step = pending.shift();

		return make_stream(
			request_model,
			(emit) =>
				respond(step, request_model, context, stream_options, emit),
			{ signal: stream_options.signal },
		);
	}

	function get_model(requested_model_id?: string): Model {
		const chosen =
			requested_model_id === undefined
				? models[0]
				: models.find((model) => model.id === requested_model_id);

		if (!chosen)
			throw new Error(`No scripted model ${requested_model_id}.`);

		return chosen;
	}

	const provider: Provider = {
		id: provider_id,
		name: options.provider ?? default_provider,
		auth: {
			apiKey: {
				name: 'Scripted',
				resolve: async () => ({ auth: {}, source: 'scripted' }),
			},
		},
		getModels: () => models,
		streamSimple: stream_simple,
	};

	return {
		provider,
		api,
		models,
		get_model,
		state,
		set_responses(responses: ScriptedResponseStep[]) {
			pending = [...responses];
		},
		append_responses(responses: ScriptedResponseStep[]) {
			pending.push(...responses);
		},
		get_pending_response_count() {
			return pending.length;
		},
	};
}
