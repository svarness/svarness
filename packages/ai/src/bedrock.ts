// Amazon Bedrock Converse streaming (`bedrock-converse-stream`).
//
// Uses the AWS SDK client for SigV4 signing, the credential chain and the
// event-stream wire format. This adapter owns the Converse request and the
// event conversion only; retries, abort and response observation stay with the
// SDK plus explicit hooks below.

import type {
	BedrockRuntimeClientConfig,
	CachePointBlock,
	ContentBlock,
	ContentBlockDeltaEvent,
	ContentBlockStartEvent,
	ContentBlockStopEvent,
	ConverseStreamCommandInput,
	ConverseStreamCommandOutput,
	ConverseStreamMetadataEvent,
	ConverseStreamOutput,
	ImageBlock,
	InferenceConfiguration,
	Message as BedrockMessage,
	SystemContentBlock,
	Tool as BedrockTool,
	ToolConfiguration,
	ToolResultContentBlock,
	ToolSpecification,
} from '@aws-sdk/client-bedrock-runtime';
import {
	BedrockRuntimeClient,
	BedrockRuntimeServiceException,
	StopReason as BedrockStopReason,
	CachePointType,
	CacheTTL,
	ConversationRole,
	ConverseStreamCommand,
	ImageFormat,
	ToolResultStatus,
} from '@aws-sdk/client-bedrock-runtime';
import * as v from 'valibot';
import {
	clamp_thinking_level,
	normalize_context,
} from './helpers.ts';
import {
	ArgumentStream,
	collapsed_system_text,
	current_tools,
	prepare_transcript,
	sanitize_surrogates,
} from './other-shared.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	ImageContent,
	JsonObject,
	JsonValue,
	Message,
	Model,
	ProviderHeaders,
	ProviderResponse,
	SimpleStreamOptions,
	StopReason,
	ThinkingLevel,
	Tool,
	ToolResultMessage,
	UserMessage,
} from './types.ts';
import { is_object } from './wire-values.ts';
import type { WireObject } from './wire-values.ts';
import { reply_for, set_usage } from './wire.ts';

const EMPTY_TEXT_PLACEHOLDER = '<empty>';

/** Same placeholder the Anthropic API path uses for redacted thinking. */
const REDACTED_THINKING_PLACEHOLDER = '[Reasoning redacted]';
const MAX_DIAGNOSTIC_VALUE_CHARS = 200;

/** The JSON document the Converse fields accept where a schema or input goes. */
type DocumentValue = NonNullable<
	ConverseStreamCommandInput['additionalModelRequestFields']
>;

const GPT_EFFORT: Record<ThinkingLevel, string> = {
	minimal: 'low',
	low: 'low',
	medium: 'medium',
	high: 'high',
	xhigh: 'xhigh',
	max: 'max',
};

const GPT_OSS_EFFORT: Record<ThinkingLevel, string> = {
	minimal: 'low',
	low: 'low',
	medium: 'medium',
	high: 'high',
	xhigh: 'high',
	max: 'high',
};

const DEFAULT_THINKING_BUDGETS: Record<ThinkingLevel, number> = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
	xhigh: 16384,
	max: 16384,
};

/**
 * Exception events the Converse union does not model; they arrive as unknown
 * stream members and are read the same way as the modelled ones.
 */
const UNMODELED_ERROR_EVENTS = new Set([
	'modelErrorException',
	'modelNotReadyException',
	'modelTimeoutException',
]);

interface OpenBlock {
	content_index: number;
	arguments?: ArgumentStream;
	redacted_chunks?: Uint8Array[];
}

/** What a streamed stop reason turns into on the assistant message. */
interface StopMapping {
	stop?: 'stop' | 'length' | 'toolUse';
	error?: string;
}

/** Static AWS credentials, which the SDK client signs with. */
interface StaticCredentials {
	accessKeyId: string;
	secretAccessKey: string;
	sessionToken?: string;
}

/** The outgoing request members this adapter reads at the build step. */
interface BuildArguments {
	request?: { headers?: Record<string, string> };
}

const http_response = v.looseObject({
	statusCode: v.number(),
	headers: v.record(
		v.string(),
		v.union([v.string(), v.number(), v.array(v.string())]),
	),
});

const json_value: v.GenericSchema<JsonValue> = v.lazy(() =>
	v.union([
		v.null(),
		v.boolean(),
		v.number(),
		v.string(),
		v.array(json_value),
		json_object,
	]),
);

const json_object: v.GenericSchema<JsonObject> = v.lazy(() =>
	v.record(v.string(), json_value),
);

/** Provider error text per BedrockRuntimeServiceException name. */
function error_prefix(name: string): string | undefined {
	switch (name) {
		case 'InternalServerException':
			return 'Internal server error';
		case 'ModelStreamErrorException':
			return 'Model stream error';
		case 'ValidationException':
			return 'Validation error';
		case 'ThrottlingException':
			return 'Throttling error';
		case 'ServiceUnavailableException':
			return 'Service unavailable';
		default:
			return undefined;
	}
}

function env_value(
	name: string,
	env: Record<string, string> | undefined,
): string | undefined {
	return env?.[name] ?? process.env[name];
}

function standard_endpoint_region(
	base_url: string,
): string | undefined {
	try {
		const hostname = new URL(base_url).hostname.toLowerCase();

		const match = hostname.match(
			/^bedrock-runtime(?:-fips)?\.([a-z0-9-]+)\.amazonaws\.com(?:\.cn)?$/,
		);

		return match?.[1];
	} catch {
		return undefined;
	}
}

function resolve_region(
	model: Model,
	options: SimpleStreamOptions,
): string | undefined {
	const configured =
		options.env?.AWS_REGION ??
		env_value('AWS_REGION', options.env) ??
		options.env?.AWS_DEFAULT_REGION ??
		env_value('AWS_DEFAULT_REGION', options.env);

	if (configured) return configured;

	const arn = model.id.match(
		/^arn:aws(?:-[a-z0-9-]+)?:bedrock:([a-z0-9-]+):/,
	);

	if (arn) return arn[1];

	return undefined;
}

function resolve_cache_retention(
	options: SimpleStreamOptions,
): string {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	return env_value('PI_CACHE_RETENTION', options.env) === 'long'
		? 'long'
		: 'short';
}

function model_candidates(model: Model): string[] {
	const values = model.name ? [model.id, model.name] : [model.id];

	return values.flatMap((value) => {
		const lower = value.toLowerCase();

		return [lower, lower.replace(/[\s_.:]+/g, '-')];
	});
}

function is_claude(model: Model): boolean {
	const candidates = model_candidates(model);

	return candidates.some(
		(value) =>
			value.includes('anthropic.claude') ||
			value.includes('anthropic/claude') ||
			value.includes('claude'),
	);
}

function supports_adaptive_thinking(model: Model): boolean {
	return model_candidates(model).some(
		(value) =>
			value.includes('opus-4-6') ||
			value.includes('opus-4-7') ||
			value.includes('opus-4-8') ||
			value.includes('opus-5') ||
			value.includes('sonnet-4-6') ||
			value.includes('sonnet-5') ||
			value.includes('haiku-5') ||
			value.includes('fable-5'),
	);
}

function supports_native_xhigh(model: Model): boolean {
	return model_candidates(model).some(
		(value) =>
			value.includes('opus-4-7') ||
			value.includes('opus-4-8') ||
			value.includes('opus-5') ||
			value.includes('sonnet-5') ||
			value.includes('haiku-5') ||
			value.includes('fable-5'),
	);
}

/** Claude models whose prompt caching works through explicit cache points. */
function supports_prompt_caching(
	model: Model,
	options: SimpleStreamOptions,
): boolean {
	const candidates = model_candidates(model);

	if (!candidates.some((value) => value.includes('claude'))) {
		return env_value('AWS_BEDROCK_FORCE_CACHE', options.env) === '1';
	}

	return candidates.some(
		(value) =>
			value.includes('fable-5') ||
			value.includes('opus-5') ||
			value.includes('sonnet-5') ||
			value.includes('haiku-5') ||
			value.includes('-4-') ||
			value.includes('claude-3-7-sonnet') ||
			value.includes('claude-3-5-haiku'),
	);
}

function map_thinking_effort(
	model: Model,
	level: ThinkingLevel,
): string {
	if (level === 'xhigh' && supports_native_xhigh(model))
		return 'xhigh';

	const mapped = model.thinkingLevelMap?.[level];

	if (mapped !== null && mapped !== undefined) return mapped;

	switch (level) {
		case 'minimal':
		case 'low':
			return 'low';
		case 'medium':
			return 'medium';
		default:
			return 'high';
	}
}

function base64_bytes(data: string): Uint8Array {
	return new Uint8Array(Buffer.from(data, 'base64'));
}

function bytes_base64(chunks: Uint8Array[]): string {
	return Buffer.concat(
		chunks.map((chunk) => Buffer.from(chunk)),
	).toString('base64');
}

function image_block(image: ImageContent): ImageBlock {
	let format: ImageFormat;

	switch (image.mimeType) {
		case 'image/jpeg':
		case 'image/jpg':
			format = ImageFormat.JPEG;
			break;
		case 'image/png':
			format = ImageFormat.PNG;
			break;
		case 'image/gif':
			format = ImageFormat.GIF;
			break;
		case 'image/webp':
			format = ImageFormat.WEBP;
			break;
		default:
			throw new Error(`Unknown image type: ${image.mimeType}`);
	}

	return { source: { bytes: base64_bytes(image.data) }, format };
}

function decode_redacted(
	signature: string | undefined,
): Uint8Array | undefined {
	if (!signature) return undefined;

	if (!/^[a-zA-Z0-9+/]*={0,2}$/u.test(signature)) return undefined;

	const bytes = base64_bytes(signature);

	return bytes.length > 0 ? bytes : undefined;
}

/** The text with lone surrogates replaced, or nothing when it is blank. */
function non_blank_text(text: string): string | undefined {
	const sanitized = sanitize_surrogates(text);

	return sanitized.trim().length === 0 ? undefined : sanitized;
}

/** Drop empty keys from a JSON document, keeping every other value as-is. */
function sanitize_document(value: JsonValue): JsonValue {
	if (Array.isArray(value)) return value.map(sanitize_document);

	if (!v.is(json_object, value)) return value;

	const result: JsonObject = {};

	for (const [key, entry] of Object.entries(value)) {
		if (key.length > 0) result[key] = sanitize_document(entry);
	}

	return result;
}

function tool_result_content(
	content: ToolResultMessage['content'],
): ToolResultContentBlock[] {
	const result: ToolResultContentBlock[] = [];

	for (const part of content) {
		if (part.type === 'image') {
			result.push({ image: image_block(part) });
			continue;
		}

		const text = non_blank_text(part.text);

		if (text !== undefined) result.push({ text });
	}

	if (result.length === 0)
		result.push({ text: EMPTY_TEXT_PLACEHOLDER });

	return result;
}

/**
 * Claude rejects images inside an error tool result. Move them after all tool
 * results of the turn, with a caption that names the call.
 */
function split_error_images(message: ToolResultMessage):
	| {
			content: ToolResultMessage['content'];
			caption: string;
			images: ImageContent[];
	  }
	| undefined {
	if (!message.isError) return undefined;

	const images = message.content.filter(
		(part): part is ImageContent => part.type === 'image',
	);

	if (images.length === 0) return undefined;

	const placeholder = '(image attached after the tool results)';
	const content: ToolResultMessage['content'] = [];
	let previous_was_placeholder = false;

	for (const part of message.content) {
		if (part.type === 'image') {
			if (!previous_was_placeholder)
				content.push({ type: 'text', text: placeholder });
			previous_was_placeholder = true;
			continue;
		}

		content.push(part);
		previous_was_placeholder = part.text === placeholder;
	}

	return {
		content,
		caption: `Images from the error result of tool call ${message.toolCallId} (${message.toolName}):`,
		images,
	};
}

function normalize_tool_call_id(id: string): string {
	const sanitized = id.replace(/[^a-zA-Z0-9_-]/g, '_');

	return sanitized.length > 64 ? sanitized.slice(0, 64) : sanitized;
}

function cache_point(
	retention: string,
): ContentBlock.CachePointMember {
	const point: CachePointBlock = { type: CachePointType.DEFAULT };

	if (retention === 'long') point.ttl = CacheTTL.ONE_HOUR;

	return { cachePoint: point };
}

function assistant_blocks(
	message: AssistantMessage,
	model: Model,
): ContentBlock[] {
	const blocks: ContentBlock[] = [];

	for (const block of message.content) {
		if (block.type === 'text') {
			const text = non_blank_text(block.text);

			if (text !== undefined) blocks.push({ text });
			continue;
		}

		if (block.type === 'toolCall') {
			// SAFETY: sanitized tool-call arguments are a JSON object, so the
			// document member holds them; only readonly variance differs.
			const input = sanitize_document(
				block.arguments,
			) as DocumentValue;

			blocks.push({
				toolUse: {
					toolUseId: block.id,
					name: block.name,
					input,
				},
			});
			continue;
		}

		if (model.compat?.supportsReasoningReplay === false) continue;

		if (block.redacted === true) {
			const redacted = decode_redacted(block.thinkingSignature);

			if (redacted !== undefined && redacted.length > 0) {
				blocks.push({
					reasoningContent: { redactedContent: redacted },
				});
			}

			continue;
		}

		const thinking = sanitize_surrogates(block.thinking);

		if (thinking.trim().length === 0) continue;

		if (is_claude(model)) {
			if (
				block.thinkingSignature === undefined ||
				block.thinkingSignature.trim() === ''
			) {
				blocks.push({ text: thinking });
				continue;
			}

			blocks.push({
				reasoningContent: {
					reasoningText: {
						text: thinking,
						signature: block.thinkingSignature,
					},
				},
			});
			continue;
		}

		blocks.push({
			reasoningContent: { reasoningText: { text: thinking } },
		});
	}

	return blocks;
}

/** One user turn: prompt text, images, or the placeholder for an empty turn. */
function user_content(
	content: UserMessage['content'],
): ContentBlock[] {
	const blocks: ContentBlock[] = [];

	if (!Array.isArray(content)) {
		blocks.push({
			text: non_blank_text(content) ?? EMPTY_TEXT_PLACEHOLDER,
		});

		return blocks;
	}

	for (const part of content) {
		if (part.type === 'text') {
			const text = non_blank_text(part.text);

			if (text !== undefined) blocks.push({ text });
			continue;
		}

		if (part.type === 'image')
			blocks.push({ image: image_block(part) });
	}

	if (blocks.length === 0)
		blocks.push({ text: EMPTY_TEXT_PLACEHOLDER });

	return blocks;
}

function convert_messages(
	messages: readonly Message[],
	model: Model,
	retention: string,
	options: SimpleStreamOptions,
): BedrockMessage[] {
	const result: BedrockMessage[] = [];

	// Bedrock has one system prompt: everything else is a turn.
	const transcript = prepare_transcript(
		messages.filter((message) => message.role !== 'system'),
		model,
		normalize_tool_call_id,
	);

	for (let index = 0; index < transcript.length; index += 1) {
		const message = transcript[index];

		if (message.role === 'user') {
			result.push({
				role: ConversationRole.USER,
				content: user_content(message.content),
			});
			continue;
		}

		if (message.role === 'assistant') {
			if (message.content.length === 0) continue;
			const content = assistant_blocks(message, model);

			if (content.length === 0) continue;
			result.push({ role: ConversationRole.ASSISTANT, content });
			continue;
		}

		if (message.role !== 'toolResult') continue;

		const tool_results: ContentBlock[] = [];
		const error_images: ContentBlock[] = [];
		let cursor = index;

		while (cursor < transcript.length) {
			const result_message = transcript[cursor];

			if (result_message.role !== 'toolResult') break;

			const split = is_claude(model)
				? split_error_images(result_message)
				: undefined;

			tool_results.push({
				toolResult: {
					toolUseId: result_message.toolCallId,
					content: tool_result_content(
						split?.content ?? result_message.content,
					),
					status: result_message.isError
						? ToolResultStatus.ERROR
						: ToolResultStatus.SUCCESS,
				},
			});

			if (split) {
				error_images.push({ text: split.caption });

				for (const image of split.images)
					error_images.push({ image: image_block(image) });
			}

			cursor += 1;
		}

		index = cursor - 1;
		result.push({
			role: ConversationRole.USER,
			content: [...tool_results, ...error_images],
		});
	}

	if (
		retention !== 'none' &&
		supports_prompt_caching(model, options) &&
		result.length > 0
	) {
		const last = result[result.length - 1];
		const content = last.content;

		if (
			last.role === ConversationRole.USER &&
			content !== undefined
		) {
			content.push(cache_point(retention));
		}
	}

	return result;
}

function build_system(
	prompt: string | undefined,
	model: Model,
	retention: string,
	options: SimpleStreamOptions,
): SystemContentBlock[] | undefined {
	if (prompt === undefined) return undefined;

	const blocks: SystemContentBlock[] = [
		{ text: sanitize_surrogates(prompt) },
	];

	if (
		retention !== 'none' &&
		supports_prompt_caching(model, options)
	) {
		blocks.push(cache_point(retention));
	}

	return blocks;
}

function tool_strictness(
	tool: Tool,
	supports_strict: boolean,
): boolean | undefined {
	const setting = tool.constrainedSampling;

	if (setting === false) return false;

	if (
		setting?.type === 'json_schema' &&
		setting.strict === 'require' &&
		supports_strict
	) {
		return true;
	}

	if (
		setting?.type === 'json_schema' &&
		setting.strict === 'prefer' &&
		supports_strict
	) {
		return true;
	}

	return undefined;
}

function convert_tools(
	tools: Tool[],
	options: SimpleStreamOptions,
	model: Model,
): ToolConfiguration | undefined {
	if (tools.length === 0 || options.toolChoice === 'none') {
		return undefined;
	}

	const supports_strict = model.compat?.supportsStrictMode === true;

	const converted: BedrockTool.ToolSpecMember[] = tools.map(
		(tool) => {
			// SAFETY: tool parameters are the JSON schema the model reads, so the
			// document member holds them unchanged; only readonly variance differs.
			const schema = tool.parameters as DocumentValue;

			const spec: ToolSpecification = {
				name: tool.name,
				description: tool.description,
				inputSchema: { json: schema },
			};

			if (tool_strictness(tool, supports_strict) === true)
				spec.strict = true;

			return { toolSpec: spec };
		},
	);

	if (options.toolChoice === 'auto') {
		return { tools: converted, toolChoice: { auto: {} } };
	}

	return { tools: converted };
}

function reasoning_fields(
	model: Model,
	options: SimpleStreamOptions,
): DocumentValue | undefined {
	if (!model.reasoning) return undefined;

	const level =
		options.reasoning !== undefined
			? clamp_thinking_level(model, options.reasoning)
			: undefined;

	const reasoning = level === 'off' ? undefined : level;
	const candidates = model_candidates(model);
	const is_gpt = candidates.some((value) => value.includes('gpt-'));

	if (!is_claude(model) && !is_gpt) {
		const effort =
			model.thinkingLevelMap?.[options.reasoning ?? 'off'];

		return effort === null || effort === undefined
			? undefined
			: { reasoning_effort: effort };
	}

	if (reasoning === undefined) return undefined;

	if (is_claude(model)) {
		// `display: summarized` and block binding are Claude 4.7+/5 fields;
		// sending them to older models (or GovCloud) is rejected.
		if (supports_adaptive_thinking(model)) {
			return {
				thinking: { type: 'adaptive', display: 'summarized' },
				output_config: {
					effort: map_thinking_effort(model, reasoning),
				},
			};
		}

		const budget_level =
			reasoning === 'xhigh' || reasoning === 'max'
				? 'high'
				: reasoning;

		const budget =
			options.thinkingBudgets?.[budget_level] ??
			DEFAULT_THINKING_BUDGETS[reasoning];

		return {
			thinking: {
				type: 'enabled',
				budget_tokens: budget,
				display: 'summarized',
			},
			anthropic_beta: ['interleaved-thinking-2025-05-14'],
		};
	}

	if (candidates.some((value) => value.includes('gpt-oss'))) {
		return { reasoning_effort: GPT_OSS_EFFORT[reasoning] };
	}

	const mapped = model.thinkingLevelMap?.[reasoning];

	return {
		reasoning: {
			effort:
				mapped === null || mapped === undefined
					? GPT_EFFORT[reasoning]
					: mapped,
		},
	};
}

function map_stop_reason(
	reason: BedrockStopReason | undefined,
): StopMapping {
	switch (reason) {
		case BedrockStopReason.END_TURN:
		case BedrockStopReason.STOP_SEQUENCE:
			return { stop: 'stop' };
		case BedrockStopReason.MAX_TOKENS:
		case BedrockStopReason.MODEL_CONTEXT_WINDOW_EXCEEDED:
			return { stop: 'length' };
		case BedrockStopReason.TOOL_USE:
			return { stop: 'toolUse' };
		default:
			return reason
				? { error: `Provider stopped with: ${reason}` }
				: { error: undefined };
	}
}

function format_error<TCause>(cause: TCause): string {
	const name = cause instanceof Error ? cause.name : 'Error';

	const message =
		cause instanceof Error ? cause.message : String(cause);

	const prefix =
		cause instanceof BedrockRuntimeServiceException
			? error_prefix(name)
			: undefined;

	return prefix === undefined ? message : `${prefix}: ${message}`;
}

/** Keep aborts as aborts; add the provider prefix to everything else. */
function wrap_error<TCause>(cause: TCause): Error {
	if (cause instanceof Error && cause.name === 'AbortError')
		return cause;

	return new Error(format_error(cause));
}

async function* iterate_stream(
	stream: AsyncIterable<ConverseStreamOutput> | undefined,
	signal: AbortSignal | undefined,
): AsyncIterable<ConverseStreamOutput> {
	if (stream === undefined) return;

	try {
		for await (const item of stream) {
			if (signal?.aborted)
				throw wrap_error(new Error('Request was aborted'));
			yield item;
		}
	} catch (cause) {
		throw wrap_error(cause);
	}
}

function normalize_diagnostic_value(
	value: string | undefined,
): string | undefined {
	if (value === undefined) return undefined;

	const trimmed = value.trim();

	return trimmed.length === 0 ||
		trimmed.length > MAX_DIAGNOSTIC_VALUE_CHARS
		? undefined
		: trimmed;
}

/** Read the stop reason without the caller's control-flow narrowing. */
function stop_reason_of(message: AssistantMessage): StopReason {
	return message.stopReason;
}

function is_reserved_header(name: string): boolean {
	const lower = name.toLowerCase();

	return (
		lower.startsWith('x-amz-') ||
		lower === 'authorization' ||
		lower === 'host'
	);
}

/** Every response header as text, as `onResponse` observers expect. */
function response_headers(
	headers: Record<string, string | number | string[]>,
) {
	const result: Record<string, string> = {};

	for (const [name, value] of Object.entries(headers)) {
		result[name] = String(value);
	}

	return result;
}

/** Apply caller headers at the build step, so SigV4 signs them. */
function add_headers_middleware(
	client: BedrockRuntimeClient,
	headers: ProviderHeaders,
): void {
	const middleware =
		<TArgs extends BuildArguments, TResult>(
			next: (args: TArgs) => Promise<TResult>,
		) =>
		async (args: TArgs): Promise<TResult> => {
			const request_headers = args.request?.headers;

			if (is_object(request_headers)) {
				for (const [name, value] of Object.entries(headers)) {
					if (value === null) delete request_headers[name];
					else if (!is_reserved_header(name))
						request_headers[name] = value;
				}
			}

			return next(args);
		};

	// SAFETY: the Smithy middleware signature is generic and unexported; this
	// shape is the documented build-step contract (`next(args)` plus request).
	client.middlewareStack.add(middleware as never, {
		step: 'build',
		name: 'svarness_custom_headers',
		priority: 'low',
	});
}

/** Observe the raw HTTP response, which `$metadata` does not fully preserve. */
function add_response_middleware(
	client: BedrockRuntimeClient,
	on_response: NonNullable<SimpleStreamOptions['onResponse']>,
	model: Model,
	observed: () => void,
): void {
	const middleware =
		<TArgs, TResult>(next: (args: TArgs) => Promise<TResult>) =>
		async (args: TArgs): Promise<TResult> => {
			const result = await next(args);

			const parsed = v.safeParse(
				v.object({ response: http_response }),
				result,
			);

			if (parsed.success) {
				const response: ProviderResponse = {
					status: parsed.output.response.statusCode,
					headers: response_headers(parsed.output.response.headers),
				};

				observed();
				await on_response(response, model);
			}

			return result;
		};

	// SAFETY: the Smithy middleware signature is generic and unexported; this
	// shape is the documented deserialize-step contract.
	client.middlewareStack.add(middleware as never, {
		step: 'deserialize',
		name: 'svarness_response_headers',
	});
}

function client_config(
	model: Model,
	options: SimpleStreamOptions,
): BedrockRuntimeClientConfig {
	const config: BedrockRuntimeClientConfig = {};

	const profile =
		options.env?.AWS_PROFILE ?? env_value('AWS_PROFILE', options.env);

	if (profile) config.profile = profile;

	const configured_region = resolve_region(model, options);
	const endpoint_region = standard_endpoint_region(model.baseUrl);

	const use_explicit_endpoint =
		endpoint_region === undefined ||
		(configured_region === undefined && profile === undefined);

	if (use_explicit_endpoint) config.endpoint = model.baseUrl;

	config.region =
		configured_region ??
		(use_explicit_endpoint ? endpoint_region : undefined) ??
		'us-east-1';

	const skip_auth =
		env_value('AWS_BEDROCK_SKIP_AUTH', options.env) === '1';

	if (skip_auth) {
		config.credentials = {
			accessKeyId: 'dummy-access-key',
			secretAccessKey: 'dummy-secret-key',
		};

		return config;
	}

	const bearer =
		options.apiKey ??
		env_value('AWS_BEARER_TOKEN_BEDROCK', options.env) ??
		undefined;

	if (bearer !== undefined) {
		config.token = { token: bearer };
		config.authSchemePreference = ['httpBearerAuth'];

		return config;
	}

	const access_key_id =
		options.env?.AWS_ACCESS_KEY_ID ??
		env_value('AWS_ACCESS_KEY_ID', options.env);

	const secret_access_key =
		options.env?.AWS_SECRET_ACCESS_KEY ??
		env_value('AWS_SECRET_ACCESS_KEY', options.env);

	const session_token =
		options.env?.AWS_SESSION_TOKEN ??
		env_value('AWS_SESSION_TOKEN', options.env);

	if (!profile && access_key_id && secret_access_key) {
		const credentials: StaticCredentials = {
			accessKeyId: access_key_id,
			secretAccessKey: secret_access_key,
		};

		if (session_token) credentials.sessionToken = session_token;

		config.credentials = credentials;
	}

	return config;
}

/** The inference config the request sends, with no empty members. */
function inference_config(
	model: Model,
	options: SimpleStreamOptions,
): InferenceConfiguration {
	const config: InferenceConfiguration = {};

	if (options.maxTokens !== undefined) {
		config.maxTokens = options.maxTokens;
	} else if (is_claude(model)) {
		config.maxTokens = model.maxTokens;
	}

	if (options.temperature !== undefined)
		config.temperature = options.temperature;

	return config;
}

function handle_content_start(
	event: ContentBlockStartEvent,
	open: Map<number, OpenBlock>,
	reply: AssistantMessage,
	emit: Emit,
): void {
	const index = event.contentBlockIndex;
	const tool_use = event.start?.toolUse;

	if (index === undefined || tool_use === undefined) return;

	reply.content.push({
		type: 'toolCall',
		id: tool_use.toolUseId ?? '',
		name: tool_use.name ?? '',
		arguments: {},
	});
	const content_index = reply.content.length - 1;
	open.set(index, { content_index, arguments: new ArgumentStream() });
	emit({
		type: 'toolcall_start',
		contentIndex: content_index,
		partial: reply,
	});
}

function handle_content_delta(
	event: ContentBlockDeltaEvent,
	open: Map<number, OpenBlock>,
	reply: AssistantMessage,
	emit: Emit,
): void {
	const index = event.contentBlockIndex;
	const delta = event.delta;

	if (index === undefined || delta === undefined) return;

	let entry = open.get(index);

	let block =
		entry === undefined
			? undefined
			: reply.content[entry.content_index];

	if (delta.text !== undefined) {
		if (entry === undefined) {
			reply.content.push({ type: 'text', text: '' });
			entry = { content_index: reply.content.length - 1 };
			open.set(index, entry);
			block = reply.content[entry.content_index];
			emit({
				type: 'text_start',
				contentIndex: entry.content_index,
				partial: reply,
			});
		}

		if (block?.type === 'text') {
			block.text += delta.text;
			emit({
				type: 'text_delta',
				contentIndex: entry.content_index,
				delta: delta.text,
				partial: reply,
			});
		}

		return;
	}

	if (
		delta.toolUse !== undefined &&
		block?.type === 'toolCall' &&
		entry?.arguments
	) {
		const fragment = delta.toolUse.input ?? '';

		block.arguments = entry.arguments.append(fragment);
		emit({
			type: 'toolcall_delta',
			contentIndex: entry.content_index,
			delta: fragment,
			partial: reply,
		});

		return;
	}

	const reasoning = delta.reasoningContent;

	if (reasoning === undefined) return;

	if (entry === undefined) {
		reply.content.push({
			type: 'thinking',
			thinking: '',
			thinkingSignature: '',
		});
		entry = { content_index: reply.content.length - 1 };
		open.set(index, entry);
		block = reply.content[entry.content_index];
		emit({
			type: 'thinking_start',
			contentIndex: entry.content_index,
			partial: reply,
		});
	}

	if (block?.type !== 'thinking') return;

	if (reasoning.text !== undefined && reasoning.text !== '') {
		block.thinking += reasoning.text;
		emit({
			type: 'thinking_delta',
			contentIndex: entry.content_index,
			delta: reasoning.text,
			partial: reply,
		});
	}

	if (reasoning.signature !== undefined && block.redacted !== true) {
		block.thinkingSignature =
			(block.thinkingSignature ?? '') + reasoning.signature;
	}

	const redacted = reasoning.redactedContent;

	if (redacted instanceof Uint8Array && redacted.length > 0) {
		if (block.redacted !== true) {
			block.redacted = true;
			block.thinkingSignature = '';
			block.thinking += REDACTED_THINKING_PLACEHOLDER;
			emit({
				type: 'thinking_delta',
				contentIndex: entry.content_index,
				delta: REDACTED_THINKING_PLACEHOLDER,
				partial: reply,
			});
		}

		entry.redacted_chunks ??= [];
		entry.redacted_chunks.push(redacted);
	}
}

function flush_redacted(
	entry: OpenBlock,
	reply: AssistantMessage,
): void {
	const block = reply.content[entry.content_index];

	if (
		block?.type !== 'thinking' ||
		entry.redacted_chunks === undefined
	)
		return;

	block.thinkingSignature = bytes_base64(entry.redacted_chunks);
	entry.redacted_chunks = undefined;
}

function flush_open_blocks(
	open: Map<number, OpenBlock>,
	reply: AssistantMessage,
): void {
	for (const entry of open.values()) flush_redacted(entry, reply);
	open.clear();
}

function handle_content_stop(
	event: ContentBlockStopEvent,
	open: Map<number, OpenBlock>,
	reply: AssistantMessage,
	emit: Emit,
): void {
	const index = event.contentBlockIndex;

	if (index === undefined) return;

	const entry = open.get(index);

	if (entry === undefined) return;
	open.delete(index);

	const block = reply.content[entry.content_index];

	if (block.type === 'text') {
		emit({
			type: 'text_end',
			contentIndex: entry.content_index,
			content: block.text,
			partial: reply,
		});

		return;
	}

	if (block.type === 'thinking') {
		flush_redacted(entry, reply);
		emit({
			type: 'thinking_end',
			contentIndex: entry.content_index,
			content: block.thinking,
			partial: reply,
		});

		return;
	}

	if (entry.arguments !== undefined) {
		const parsed = entry.arguments.finish();
		block.arguments = parsed.arguments;

		if (parsed.arguments_error !== undefined)
			block.argumentsError = parsed.arguments_error;
	}

	emit({
		type: 'toolcall_end',
		contentIndex: entry.content_index,
		toolCall: block,
		partial: reply,
	});
}

function handle_metadata(
	metadata: ConverseStreamMetadataEvent,
	model: Model,
	reply: AssistantMessage,
): void {
	const usage = metadata.usage;

	if (usage === undefined) return;

	set_usage(reply, model, {
		input: usage.inputTokens ?? 0,
		output: usage.outputTokens ?? 0,
		cacheRead: usage.cacheReadInputTokens ?? 0,
		cacheWrite: usage.cacheWriteInputTokens ?? 0,
	});

	if (usage.totalTokens !== undefined)
		reply.usage.totalTokens = usage.totalTokens;

	const cache_write_1h = (usage.cacheDetails ?? []).reduce(
		(total, detail) =>
			detail.ttl === CacheTTL.ONE_HOUR &&
			detail.inputTokens !== undefined
				? total + detail.inputTokens
				: total,
		0,
	);

	if (cache_write_1h > 0) reply.usage.cacheWrite1h = cache_write_1h;
}

/**
 * An exception event that arrived as an unknown member, which the union does
 * not model but the wire can still carry.
 */
function unmodeled_error(
	item: ConverseStreamOutput,
): Error | undefined {
	const unknown = item.$unknown;

	if (unknown === undefined) return undefined;

	const [name, payload] = unknown;

	return UNMODELED_ERROR_EVENTS.has(name)
		? wrap_error(payload)
		: undefined;
}

/**
 * The request as the loose wire object `onPayload` receives: the same value and
 * the same reference, with members read as unknown.
 */
function wire_view<TInput extends object>(input: TInput): WireObject {
	// SAFETY: a Converse request is a JSON object, so every member is an unknown
	// value; TypeScript only withholds the implicit index signature.
	return input as WireObject;
}

/** The command input, with any replacement the caller's hook supplied. */
async function payload_override<TInput extends object>(
	command_input: TInput,
	model: Model,
	options: SimpleStreamOptions,
): Promise<TInput> {
	const replacement = await options.onPayload?.(
		wire_view(command_input),
		model,
	);

	if (replacement === undefined || !is_object(replacement))
		return command_input;

	// SAFETY: `onPayload` is handed this request and may only replace it with a
	// Converse request of the same shape; its wire type cannot state that.
	return replacement as TInput;
}

/**
 * One Bedrock Converse reply. The SDK owns signing and the event-stream framing;
 * this function owns the Converse request and the conversion into harness
 * events and an `AssistantMessage`.
 */
export async function bedrock(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	if (options.fetch && options.fetch !== globalThis.fetch) {
		throw new Error(
			'Custom fetch is not supported by the Amazon Bedrock adapter',
		);
	}

	const reply = reply_for(model);
	reply.stopReason = 'pending';
	const open = new Map<number, OpenBlock>();
	const retention = resolve_cache_retention(options);

	const config = client_config(model, options);
	const client = new BedrockRuntimeClient(config);

	let observed_raw_response = false;

	if (options.onResponse) {
		add_response_middleware(client, options.onResponse, model, () => {
			observed_raw_response = true;
		});
	}

	if (options.headers)
		add_headers_middleware(client, options.headers);

	const normalized = normalize_context(context);
	const prompt = collapsed_system_text(normalized.messages);
	const tools = current_tools(normalized.messages);

	const command_input: ConverseStreamCommandInput = {
		modelId: model.id,
		messages: convert_messages(
			normalized.messages,
			model,
			retention,
			options,
		),
		system: build_system(prompt, model, retention, options),
		inferenceConfig: inference_config(model, options),
		toolConfig: convert_tools(tools, options, model),
		additionalModelRequestFields: reasoning_fields(model, options),
	};

	const request_input = await payload_override(
		command_input,
		model,
		options,
	);

	let response: ConverseStreamCommandOutput;

	try {
		response = await send_converse(client, request_input, options);
	} catch (cause) {
		throw wrap_error(cause);
	}

	const request_id = normalize_diagnostic_value(
		response.$metadata.requestId,
	);

	if (
		!observed_raw_response &&
		response.$metadata.httpStatusCode !== undefined
	) {
		await options.onResponse?.(
			{
				status: response.$metadata.httpStatusCode,
				headers:
					request_id === undefined
						? {}
						: { 'x-amzn-requestid': request_id },
			},
			model,
		);
	}

	for await (const item of iterate_stream(
		response.stream,
		options.signal,
	)) {
		if (item.messageStart !== undefined) {
			if (item.messageStart.role !== ConversationRole.ASSISTANT) {
				throw new Error(
					'Unexpected assistant message start but got user message start instead',
				);
			}

			continue;
		}

		if (item.contentBlockStart !== undefined) {
			handle_content_start(item.contentBlockStart, open, reply, emit);
			continue;
		}

		if (item.contentBlockDelta !== undefined) {
			handle_content_delta(item.contentBlockDelta, open, reply, emit);
			continue;
		}

		if (item.contentBlockStop !== undefined) {
			handle_content_stop(item.contentBlockStop, open, reply, emit);
			continue;
		}

		if (item.messageStop !== undefined) {
			const raw = item.messageStop.stopReason;
			reply.rawStopReason = raw;
			const mapped = map_stop_reason(raw);

			if (mapped.stop) reply.stopReason = mapped.stop;

			if (mapped.error) reply.errorMessage = mapped.error;
			continue;
		}

		if (item.metadata !== undefined) {
			handle_metadata(item.metadata, model, reply);
			continue;
		}

		const exception =
			item.internalServerException ??
			item.modelStreamErrorException ??
			item.validationException ??
			item.throttlingException ??
			item.serviceUnavailableException;

		if (exception !== undefined) throw wrap_error(exception);

		const unmodeled = unmodeled_error(item);

		if (unmodeled !== undefined) throw unmodeled;
	}

	flush_open_blocks(open, reply);

	const final_reason = stop_reason_of(reply);

	if (options.signal?.aborted) throw new Error('Request was aborted');

	if (final_reason === 'pending')
		throw new Error('Bedrock stream ended without a stop reason');

	if (final_reason === 'error' || final_reason === 'aborted') {
		throw new Error(
			reply.errorMessage ?? 'An unknown error occurred',
		);
	}

	return reply;
}

/** The Converse stream command, sent with the caller's abort signal. */
function send_converse(
	client: BedrockRuntimeClient,
	input: ConverseStreamCommandInput,
	options: SimpleStreamOptions,
): Promise<ConverseStreamCommandOutput> {
	return client.send(new ConverseStreamCommand(input), {
		abortSignal: options.signal,
	});
}
