/**
 * Anthropic Messages adapter: request conversion, multi-turn replay, thinking
 * signatures, prompt caching, tools and usage over the Messages SSE stream.
 *
 * Facts and defaults come from the model catalog (`model.compat`), the request
 * options and the documented Messages API; the code here is independent.
 * `make_stream` owns `start`/`done`/`error`, so this module only emits block
 * updates and returns the final message.
 */
import { reply_room } from './estimate.ts';
import {
	clamp_thinking_level,
	normalize_context,
} from './helpers.ts';
import { ProviderResponseError } from './provider-error.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	ImageContent,
	JsonObject,
	JsonValue,
	Message,
	Model,
	ModelThinkingLevel,
	SimpleStreamOptions,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	Usage,
} from './types.ts';
import {
	is_boolean,
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	type WireObject,
} from './wire-values.ts';
import {
	parse_args,
	post_json,
	reply_for,
	set_usage,
	sse,
} from './wire.ts';

// ---------------------------------------------------------------------------
// Facts and defaults
// ---------------------------------------------------------------------------

/** Messages API version sent when neither the model nor the caller names one. */
const anthropic_version = '2023-06-01';

/** Thinking text Anthropic returns unless asked to omit it. */
const thinking_display = 'summarized';

/** Text stored for a thinking block replaced by a safety filter. */
const redacted_thinking_text = '[Reasoning redacted]';

/** Tokens always left for the answer when a thinking budget shares the ceiling. */
const minimum_answer_tokens = 1024;

/** Thinking token budgets when the caller does not supply `thinkingBudgets`. */
const default_thinking_budgets = {
	minimal: 1024,
	low: 2048,
	medium: 8192,
	high: 16384,
} satisfies Record<'minimal' | 'low' | 'medium' | 'high', number>;

/** A thinking level that names a token budget. */
type BudgetLevel = keyof typeof default_thinking_budgets;

/** Text standing in for an unreadable image. */
const user_image_placeholder =
	'(image omitted: model does not support images)';

const tool_image_placeholder =
	'(tool image omitted: model does not support images)';

const image_only_text = '(see attached image)';
const tool_image_caption = 'Attached image(s) from tool result:';
const no_tool_output = '(no tool output)';
const no_result_provided = 'No result provided';

/** Beta values this adapter adds to the request. Facts about the API surface. */
const claude_code_betas = [
	'claude-code-20250219',
	'oauth-2025-04-20',
];

const interleaved_thinking_beta = 'interleaved-thinking-2025-05-14';

const fine_grained_tool_streaming_beta =
	'fine-grained-tool-streaming-2025-05-14';

/** Anthropic's limit on a tool call id. */
const max_tool_call_id_length = 64;

/** Schema keywords Anthropic's strict tool mode rejects for the whole request. */
const strict_unsupported_keywords = new Set([
	'minimum',
	'maximum',
	'exclusiveMinimum',
	'exclusiveMaximum',
	'multipleOf',
	'maxItems',
	'uniqueItems',
	'minContains',
	'maxContains',
	'minProperties',
	'maxProperties',
]);

/** String formats Anthropic's strict tool mode accepts. */
const strict_string_formats = new Set([
	'date-time',
	'time',
	'date',
	'duration',
	'email',
	'hostname',
	'uri',
	'ipv4',
	'ipv6',
	'uuid',
]);

/** Keywords whose value is checked data, not a schema to walk. */
const schema_data_keywords = new Set([
	'const',
	'enum',
	'default',
	'examples',
	'example',
]);

/** Prefix of an Anthropic subscription (Claude Pro/Max) access token. */
const oauth_token_prefix = 'sk-ant-oat';

// ---------------------------------------------------------------------------
// Compatibility settings
// ---------------------------------------------------------------------------

interface FallbackModel {
	provider?: string;
	model?: string;
	cost?: Model['cost'];
}

interface AnthropicCompat {
	supports_eager_tool_input_streaming: boolean;
	supports_long_cache_retention: boolean;
	send_session_affinity_headers: boolean;
	session_affinity_format: string | undefined;
	supports_cache_control_on_tools: boolean;
	supports_temperature: boolean;
	allow_empty_signature: boolean;
	supports_strict_tools: boolean;
	force_adaptive_thinking: boolean;
	allowed_fallback_models: FallbackModel[];
}

function boolean_override(
	source: WireObject,
	key: string,
	fallback: boolean,
): boolean {
	const value = source[key];

	return is_boolean(value) ? value : fallback;
}

function string_override(
	source: WireObject,
	key: string,
	fallback: string | undefined,
): string | undefined {
	const value = source[key];

	return is_string(value) ? value : fallback;
}

function fallback_models<T>(value: T): FallbackModel[] {
	if (!Array.isArray(value)) return [];

	return value.filter((entry): entry is FallbackModel =>
		is_object(entry),
	);
}

/**
 * Defaults for one host, then every `model.compat` flag this adapter reads.
 * Gateways that drop unknown request fields must not be sent a field they
 * would silently ignore, so the defaults stay conservative.
 */
function resolve_compat(model: Model): AnthropicCompat {
	const declared: WireObject = model.compat ?? {};

	const is_openrouter =
		model.provider === 'openrouter' ||
		model.baseUrl.includes('openrouter.ai');

	return {
		supports_eager_tool_input_streaming: boolean_override(
			declared,
			'supportsEagerToolInputStreaming',
			true,
		),
		supports_long_cache_retention: boolean_override(
			declared,
			'supportsLongCacheRetention',
			true,
		),
		send_session_affinity_headers: boolean_override(
			declared,
			'sendSessionAffinityHeaders',
			is_openrouter,
		),
		session_affinity_format: string_override(
			declared,
			'sessionAffinityFormat',
			is_openrouter ? 'openrouter' : undefined,
		),
		supports_cache_control_on_tools: boolean_override(
			declared,
			'supportsCacheControlOnTools',
			true,
		),
		supports_temperature: boolean_override(
			declared,
			'supportsTemperature',
			true,
		),
		allow_empty_signature: boolean_override(
			declared,
			'allowEmptySignature',
			false,
		),
		supports_strict_tools: boolean_override(
			declared,
			'supportsStrictTools',
			false,
		),
		force_adaptive_thinking: boolean_override(
			declared,
			'forceAdaptiveThinking',
			false,
		),
		allowed_fallback_models: fallback_models(
			declared.allowedFallbackModels,
		),
	};
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

function messages_url(base_url: string): string {
	return `${base_url.replace(/\/+$/, '')}/v1/messages`;
}

function resolve_api_key(
	model: Model,
	options: SimpleStreamOptions,
): string {
	if (options.apiKey !== undefined && options.apiKey !== '')
		return options.apiKey;

	// Header-owned auth: the caller names the credential header itself.
	for (const [name, value] of Object.entries(options.headers ?? {})) {
		const lowered = name.toLowerCase();

		if (
			(lowered === 'authorization' ||
				lowered === 'x-api-key' ||
				lowered === 'cf-aig-authorization') &&
			value !== null &&
			value.trim() !== ''
		) {
			return '';
		}
	}

	throw new Error(`No API key for provider: ${model.provider}`);
}

function is_oauth_token(api_key: string): boolean {
	return api_key.startsWith(oauth_token_prefix);
}

function resolve_retention(
	options: SimpleStreamOptions,
): 'none' | 'short' | 'long' {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	return options.env?.PI_CACHE_RETENTION === 'long'
		? 'long'
		: 'short';
}

function cache_control_for(
	compat: AnthropicCompat,
	retention: 'none' | 'short' | 'long',
): WireObject | undefined {
	if (retention === 'none') return undefined;

	const ttl =
		retention === 'long' && compat.supports_long_cache_retention;

	const control: WireObject = { type: 'ephemeral' };

	if (ttl) control.ttl = '1h';

	return control;
}

function has_header(
	headers: Record<string, string | null> | undefined,
	name: string,
): boolean {
	for (const key of Object.keys(headers ?? {})) {
		if (key.toLowerCase() === name) return true;
	}

	return false;
}

function request_headers(
	model: Model,
	options: SimpleStreamOptions,
	api_key: string,
	compat: AnthropicCompat,
	session_id: string | undefined,
) {
	const headers: Record<string, string> = {};

	headers.accept = 'text/event-stream';

	const oauth = is_oauth_token(api_key);

	if (oauth) headers.authorization = `Bearer ${api_key}`;
	// GitHub Copilot's Messages endpoint takes its own token as a bearer.
	else if (model.provider === 'github-copilot' && api_key !== '')
		headers.authorization = `Bearer ${api_key}`;
	else if (api_key !== '') headers['x-api-key'] = api_key;

	if (
		!has_header(model.headers, 'anthropic-version') &&
		!has_header(options.headers ?? undefined, 'anthropic-version')
	) {
		headers['anthropic-version'] = anthropic_version;
	}

	// The browser-access header is what lets a non-SDK client call the API.
	headers['anthropic-dangerous-direct-browser-access'] = 'true';

	if (
		session_id !== undefined &&
		compat.send_session_affinity_headers
	) {
		const name =
			compat.session_affinity_format === 'openrouter'
				? 'x-session-id'
				: 'x-session-affinity';

		headers[name] = session_id;
	}

	return headers;
}

interface ThinkingPlan {
	level: ModelThinkingLevel;
	enabled: boolean;
	max_tokens: number;
	thinking: WireObject | undefined;
	output_config: WireObject | undefined;
	provider_thinking_level: string | undefined;
}

/** The Anthropic effort value for a thinking level: the mapped one, else a link. */
function effort_for(model: Model, level: ModelThinkingLevel): string {
	const mapped = model.thinkingLevelMap?.[level];

	if (is_string(mapped)) return mapped;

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

/** The budget key for a thinking level: `xhigh` and `max` share `high`. */
function budget_level(level: ModelThinkingLevel): BudgetLevel {
	if (level === 'minimal' || level === 'low' || level === 'medium')
		return level;

	return 'high';
}

function thinking_budget(
	level: ModelThinkingLevel,
	options: SimpleStreamOptions,
): number {
	const key = budget_level(level);

	return (
		options.thinkingBudgets?.[key] ?? default_thinking_budgets[key]
	);
}

/**
 * What this request asks of thinking. Older models take a token budget, whose
 * ceiling shares `max_tokens` with the answer; adaptive models take an effort
 * level and fit their thinking inside `max_tokens`.
 */
function thinking_plan(
	model: Model,
	options: SimpleStreamOptions,
	compat: AnthropicCompat,
	room: number,
): ThinkingPlan {
	const requested = options.reasoning;

	const level =
		model.reasoning && requested !== undefined
			? clamp_thinking_level(model, requested)
			: 'off';

	const enabled = model.reasoning && level !== 'off';
	const carry = Math.min(options.maxTokens ?? model.maxTokens, room);

	const plan: ThinkingPlan = {
		level,
		enabled,
		max_tokens: carry,
		thinking: undefined,
		output_config: undefined,
		provider_thinking_level: undefined,
	};

	if (!model.reasoning) return plan;

	if (!enabled) {
		// `off: null` marks a model that always thinks; it rejects disabled.
		if (model.thinkingLevelMap?.off !== null)
			plan.thinking = { type: 'disabled' };

		return plan;
	}

	if (compat.force_adaptive_thinking) {
		const effort = effort_for(model, level);

		plan.thinking = { type: 'adaptive', display: thinking_display };
		plan.output_config = { effort };
		plan.provider_thinking_level = effort;

		return plan;
	}

	const budget = thinking_budget(level, options);

	const adjusted = Math.min(carry + budget, model.maxTokens, room);

	const capped = Math.min(
		budget,
		Math.max(0, adjusted - minimum_answer_tokens),
	);

	plan.max_tokens = adjusted;
	plan.thinking = {
		type: 'enabled',
		budget_tokens: capped,
		display: thinking_display,
	};

	return plan;
}

function beta_features(
	model: Model,
	options: SimpleStreamOptions,
	compat: AnthropicCompat,
	api_key: string,
	tool_count: number,
	thinking_enabled: boolean,
): string[] {
	const features: string[] = [];

	if (is_oauth_token(api_key)) features.push(...claude_code_betas);

	if (tool_count > 0 && !compat.supports_eager_tool_input_streaming)
		features.push(fine_grained_tool_streaming_beta);

	// Adaptive thinking has interleaved thinking built in.
	if (
		model.reasoning &&
		thinking_enabled &&
		!compat.force_adaptive_thinking
	) {
		features.push(interleaved_thinking_beta);
	}

	// The previous package let a caller answer with no features at all.
	if (options.headers !== undefined) {
		for (const [name, value] of Object.entries(options.headers)) {
			if (name.toLowerCase() === 'anthropic-beta' && value === null)
				return [];
		}
	}

	return [...new Set(features)];
}

interface BuiltBody {
	body: WireObject;
	provider_thinking_level: string | undefined;
}

function build_body(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	compat: AnthropicCompat,
	cache_control: WireObject | undefined,
	api_key: string,
): BuiltBody {
	const normalized = normalize_context(context);
	const system = collect_system(normalized.messages);
	const prepared = prepare_messages(normalized.messages, model);

	const messages = convert_messages(
		prepared,
		model,
		compat,
		cache_control,
	);

	const tools = convert_tools(system.tools, compat, cache_control);

	const plan = thinking_plan(
		model,
		options,
		compat,
		reply_room(model.contextWindow, normalized.messages),
	);

	const betas = beta_features(
		model,
		options,
		compat,
		api_key,
		tools.length,
		plan.enabled,
	);

	const body: WireObject = {
		model: model.id,
		messages,
		max_tokens: plan.max_tokens,
		stream: true,
	};

	if (betas.length > 0) body.betas = betas;

	if (system.text.length > 0) {
		const prompt: WireObject = {
			type: 'text',
			text: sanitize_surrogates(system.text),
		};

		if (cache_control !== undefined)
			prompt.cache_control = cache_control;

		body.system = [prompt];
	}

	if (tools.length > 0) body.tools = tools;

	if (plan.thinking !== undefined) body.thinking = plan.thinking;

	if (plan.output_config !== undefined)
		body.output_config = plan.output_config;

	if (
		options.temperature !== undefined &&
		!plan.enabled &&
		compat.supports_temperature
	) {
		body.temperature = options.temperature;
	}

	if (options.metadata !== undefined) {
		const user_id = options.metadata.user_id;

		if (is_string(user_id)) body.metadata = { user_id };
	}

	if (options.toolChoice !== undefined)
		body.tool_choice = { type: options.toolChoice };

	if (compat.allowed_fallback_models.length > 0) {
		body.fallbacks = compat.allowed_fallback_models.map(
			(fallback) => ({
				model: fallback.model,
			}),
		);
	}

	apply_sampling(body, model, plan.level, options);

	return {
		body,
		provider_thinking_level: plan.provider_thinking_level,
	};
}

/** Model and per-request sampling parameters win over the named request fields. */
function apply_sampling(
	body: WireObject,
	model: Model,
	level: ModelThinkingLevel,
	options: SimpleStreamOptions,
): void {
	const by_level = model.samplingParamsByThinkingLevel?.[level];

	const merged: WireObject = {
		...model.samplingParams,
		...by_level,
		...options.samplingParams,
	};

	if (Object.keys(merged).length > 0) Object.assign(body, merged);
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** A tool asks for JSON-schema constrained sampling; `prefer` means "when possible". */
function wants_strict_tool(tool: Tool): boolean {
	const sampling = tool.constrainedSampling;

	if (sampling === undefined || sampling === false) return false;

	return sampling.type === 'json_schema';
}

/** A JSON value that is an object, so a schema walk can read its members. */
function is_json_object(value: JsonValue): value is JsonObject {
	return is_object(value);
}

/**
 * Whether the schema avoids every keyword Anthropic rejects in strict mode.
 * A schema that uses them is sent without `strict` rather than rewritten, so
 * the declared constraints keep their meaning.
 */
function strict_schema_compatible(node: JsonValue): boolean {
	if (Array.isArray(node))
		return node.every((entry) => strict_schema_compatible(entry));

	if (!is_json_object(node)) return true;

	if (is_string(node.$ref)) return true;

	for (const key of Object.keys(node)) {
		const value = node[key];

		if (schema_data_keywords.has(key)) continue;

		if (strict_unsupported_keywords.has(key)) return false;

		if (key === 'minItems') {
			if (is_number(value) && value !== 0 && value !== 1)
				return false;
			continue;
		}

		if (key === 'format') {
			if (!is_string(value) || !strict_string_formats.has(value))
				return false;
			continue;
		}

		if (!strict_schema_compatible(value)) return false;
	}

	return true;
}

function use_strict_tools(
	tool: Tool,
	compat: AnthropicCompat,
): boolean {
	if (!compat.supports_strict_tools) return false;

	if (!wants_strict_tool(tool)) return false;

	return strict_schema_compatible(tool.parameters);
}

/**
 * The tool's input schema as Anthropic accepts it: `type`, `properties` and
 * `required`, plus the root keywords a schema needs for definitions and
 * additional members. A root `anyOf`/`oneOf`/`allOf` is rejected, so only its
 * declared shape travels.
 */
function input_schema(tool: Tool): WireObject {
	const parameters: WireObject = is_object(tool.parameters)
		? tool.parameters
		: {};

	const properties = is_object(parameters.properties)
		? parameters.properties
		: {};

	const required = Array.isArray(parameters.required)
		? parameters.required
		: [];

	const schema: WireObject = {
		type: 'object',
		properties,
		required,
	};

	if (parameters.additionalProperties !== undefined)
		schema.additionalProperties = parameters.additionalProperties;

	if (parameters.$schema !== undefined)
		schema.$schema = parameters.$schema;

	if (parameters.$defs !== undefined) schema.$defs = parameters.$defs;

	if (parameters.definitions !== undefined)
		schema.definitions = parameters.definitions;

	return schema;
}

function convert_tools(
	tools: Tool[],
	compat: AnthropicCompat,
	cache_control: WireObject | undefined,
): WireObject[] {
	const tool_cache_control = compat.supports_cache_control_on_tools
		? cache_control
		: undefined;

	return tools.map((tool, index) => {
		const strict = use_strict_tools(tool, compat);

		const definition: WireObject = {
			name: tool.name,
			description: tool.description,
			input_schema: input_schema(tool),
		};

		if (compat.supports_eager_tool_input_streaming)
			definition.eager_input_streaming = true;

		if (strict) definition.strict = true;

		if (
			tool_cache_control !== undefined &&
			index === tools.length - 1
		)
			definition.cache_control = tool_cache_control;

		return definition;
	});
}

// ---------------------------------------------------------------------------
// Transcript
// ---------------------------------------------------------------------------

interface CollectedSystem {
	text: string;
	tools: Tool[];
}

/** The prompt and the tool list every system message carries, in order. */
function collect_system(messages: Message[]): CollectedSystem {
	const texts: string[] = [];
	const tools: Tool[] = [];

	for (const message of messages) {
		if (message.role !== 'system') continue;

		const text = system_text(message.content);

		if (text.length > 0) texts.push(text);

		if (Array.isArray(message.toolsAdded))
			tools.push(...message.toolsAdded);
	}

	return { text: texts.join('\n\n'), tools };
}

function system_text(content: string | TextContent[]): string {
	if (is_string(content)) return content;

	return content
		.filter((block): block is TextContent => block.type === 'text')
		.map((block) => block.text)
		.join('\n\n');
}

/**
 * Replay-side normalisation: drop another model's thinking, strip replay data
 * only its own model can use, and answer orphaned or aborted tool rounds so the
 * transcript is one Anthropic accepts.
 */
function prepare_messages(
	messages: Message[],
	model: Model,
): Message[] {
	const image_supported = model.input.includes('image');

	const image_limited = messages.map((message) => {
		if (image_supported) return message;

		if (message.role === 'user' && Array.isArray(message.content)) {
			return {
				...message,
				content: replace_images(
					message.content,
					user_image_placeholder,
				),
			};
		}

		if (message.role === 'toolResult') {
			return {
				...message,
				content: replace_images(
					message.content,
					tool_image_placeholder,
				),
			};
		}

		return message;
	});

	const normalized_ids = new Map<string, string>();

	const cleaned = image_limited.map((message) => {
		if (message.role === 'system' || message.role === 'user')
			return message;

		if (message.role === 'toolResult') {
			const mapped = normalized_ids.get(message.toolCallId);

			return mapped === undefined
				? message
				: { ...message, toolCallId: mapped };
		}

		const same_model =
			message.provider === model.provider &&
			message.api === model.api &&
			message.model === model.id;

		const content: (TextContent | ThinkingContent | ToolCall)[] = [];

		for (const block of message.content) {
			if (block.type === 'thinking') {
				// Another model's thinking is not valid replay data for this one.
				if (same_model) content.push(block);
				continue;
			}

			if (block.type === 'toolCall' && !same_model) {
				const id = normalize_tool_call_id(block.id);

				if (id !== block.id) normalized_ids.set(block.id, id);

				content.push({ ...block, id });
				continue;
			}

			content.push(block);
		}

		return { ...message, content };
	});

	const result: Message[] = [];
	let pending_calls: ToolCall[] = [];
	let answered = new Set<string>();
	const held_system: Message[] = [];

	const close_pending_calls = (): void => {
		for (const call of pending_calls) {
			if (answered.has(call.id)) continue;

			result.push({
				role: 'toolResult',
				toolCallId: call.id,
				toolName: call.name,
				content: [{ type: 'text', text: no_result_provided }],
				isError: true,
				timestamp: Date.now(),
			});
		}

		pending_calls = [];
		answered = new Set();
		result.push(...held_system);
		held_system.length = 0;
	};

	for (const message of cleaned) {
		if (message.role === 'assistant') {
			close_pending_calls();

			// An errored or aborted turn is incomplete: it may hold partial calls.
			if (
				message.stopReason === 'error' ||
				message.stopReason === 'aborted'
			) {
				continue;
			}

			const calls = message.content.filter(
				(block): block is ToolCall => block.type === 'toolCall',
			);

			if (calls.length > 0) {
				pending_calls = calls;
				answered = new Set();
			}

			result.push(message);
			continue;
		}

		if (message.role === 'toolResult') {
			answered.add(message.toolCallId);
			result.push(message);
			continue;
		}

		if (message.role === 'system') {
			// Kept out of the call/result run so a later result is not duplicated.
			if (pending_calls.length > 0) held_system.push(message);
			else result.push(message);
			continue;
		}

		close_pending_calls();
		result.push(message);
	}

	close_pending_calls();

	return result;
}

/** Replace image blocks with one placeholder each, collapsing runs of them. */
function replace_images(
	content: (TextContent | ImageContent)[],
	placeholder: string,
): (TextContent | ImageContent)[] {
	const replaced: (TextContent | ImageContent)[] = [];
	let previous_was_placeholder = false;

	for (const block of content) {
		if (block.type === 'image') {
			if (!previous_was_placeholder)
				replaced.push({ type: 'text', text: placeholder });

			previous_was_placeholder = true;
			continue;
		}

		replaced.push(block);
		previous_was_placeholder =
			block.type === 'text' && block.text === placeholder;
	}

	return replaced;
}

/** Anthropic's tool call id pattern: `^[a-zA-Z0-9_-]+$`, at most 64 characters. */
function normalize_tool_call_id(id: string): string {
	return id
		.replace(/[^a-zA-Z0-9_-]/g, '_')
		.slice(0, max_tool_call_id_length);
}

function convert_messages(
	messages: Message[],
	model: Model,
	compat: AnthropicCompat,
	cache_control: WireObject | undefined,
): WireObject[] {
	const params: WireObject[] = [];

	for (let index = 0; index < messages.length; index++) {
		const message = messages[index];

		// Folded into `system` by `collect_system`.
		if (message.role === 'system') continue;

		if (message.role === 'user') {
			const content = user_content(message.content);

			if (content !== undefined)
				params.push({ role: 'user', content });

			continue;
		}

		if (message.role === 'assistant') {
			const content = assistant_content(message, compat);

			if (content.length > 0)
				params.push({ role: 'assistant', content });

			continue;
		}

		// Tool results: consecutive ones share one user message.
		const results: WireObject[] = [];
		const trailing_images: WireObject[] = [];
		let cursor = index;

		for (; cursor < messages.length; cursor++) {
			const entry = messages[cursor];

			if (entry.role !== 'toolResult') break;

			const text = entry.content
				.filter(
					(block): block is TextContent => block.type === 'text',
				)
				.map((block) => block.text)
				.join('\n');

			const images = entry.content.filter(
				(block): block is ImageContent => block.type === 'image',
			);

			// Error results may not carry images, so they follow the results.
			if (entry.isError && images.length > 0) {
				results.push({
					type: 'tool_result',
					tool_use_id: entry.toolCallId,
					content: sanitize_surrogates(text || no_tool_output),
					is_error: true,
				});
				trailing_images.push(
					{ type: 'text', text: tool_image_caption },
					...images.map(image_block),
				);
				continue;
			}

			results.push({
				type: 'tool_result',
				tool_use_id: entry.toolCallId,
				content: result_content(entry.content),
				is_error: entry.isError,
			});
		}

		index = cursor - 1;
		params.push({
			role: 'user',
			content: [...results, ...trailing_images],
		});
	}

	mark_cache_tail(params, cache_control);

	return params;
}

function user_content(
	content: string | (TextContent | ImageContent)[],
): string | WireObject[] | undefined {
	if (is_string(content))
		return content.trim().length > 0
			? sanitize_surrogates(content)
			: undefined;

	const blocks: WireObject[] = [];

	for (const block of content) {
		if (block.type === 'text') {
			if (block.text.trim().length === 0) continue;

			blocks.push({
				type: 'text',
				text: sanitize_surrogates(block.text),
			});
			continue;
		}

		if (block.type === 'image') blocks.push(image_block(block));
	}

	return blocks.length > 0 ? blocks : undefined;
}

function result_content(
	content: (TextContent | ImageContent)[],
): string | WireObject[] {
	const texts: string[] = [];
	const images: ImageContent[] = [];

	for (const block of content) {
		if (block.type === 'text') texts.push(block.text);
		else images.push(block);
	}

	const text = texts.join('\n');

	if (images.length === 0)
		return sanitize_surrogates(text || no_tool_output);

	const blocks: WireObject[] = [];

	if (text.trim().length > 0)
		blocks.push({ type: 'text', text: sanitize_surrogates(text) });

	if (blocks.length === 0)
		blocks.push({ type: 'text', text: image_only_text });

	blocks.push(...images.map(image_block));

	return blocks;
}

function image_block(image: ImageContent): WireObject {
	return {
		type: 'image',
		source: {
			type: 'base64',
			media_type: image.mimeType,
			data: image.data,
		},
	};
}

function assistant_content(
	message: AssistantMessage,
	compat: AnthropicCompat,
): WireObject[] {
	const blocks: WireObject[] = [];

	for (const block of message.content) {
		if (block.type === 'text') {
			if (block.text.trim().length === 0) continue;

			blocks.push({
				type: 'text',
				text: sanitize_surrogates(block.text),
			});
			continue;
		}

		if (block.type === 'thinking') {
			if (block.redacted === true) {
				if (is_string(block.thinkingSignature))
					blocks.push({
						type: 'redacted_thinking',
						data: block.thinkingSignature,
					});
				continue;
			}

			const signature = block.thinkingSignature;

			const has_signature =
				is_string(signature) && signature.trim().length > 0;

			if (block.thinking.trim().length === 0 && !has_signature)
				continue;

			// A thinking block without a signature (an aborted stream) cannot be
			// replayed as thinking to Anthropic; it reads as text instead, unless
			// this model accepts empty signatures.
			if (!has_signature) {
				blocks.push(
					compat.allow_empty_signature
						? {
								type: 'thinking',
								thinking: sanitize_surrogates(block.thinking),
								signature: '',
							}
						: {
								type: 'text',
								text: sanitize_surrogates(block.thinking),
							},
				);
				continue;
			}

			blocks.push({
				type: 'thinking',
				thinking: sanitize_surrogates(block.thinking),
				signature,
			});
			continue;
		}

		blocks.push({
			type: 'tool_use',
			id: block.id,
			name: block.name,
			input: block.arguments ?? {},
		});
	}

	return blocks;
}

/** Mark the tail of the conversation so the next request reads a cached prefix. */
function mark_cache_tail(
	params: WireObject[],
	cache_control: WireObject | undefined,
): void {
	if (cache_control === undefined || params.length === 0) return;

	const last = params[params.length - 1];
	const content = last.content;

	// A breakpoint belongs on the prompt side; an assistant turn is never one.
	if (last.role !== 'user') return;

	if (is_string(content)) {
		last.content = [{ type: 'text', text: content, cache_control }];

		return;
	}

	if (!Array.isArray(content) || content.length === 0) return;

	const final = content[content.length - 1];

	if (!is_object(final)) return;

	if (
		final.type === 'text' ||
		final.type === 'image' ||
		final.type === 'tool_result'
	) {
		final.cache_control = cache_control;
	}
}

// ---------------------------------------------------------------------------
// Stream
// ---------------------------------------------------------------------------

interface OpenBlock {
	content_index: number;
	block: TextContent | ThinkingContent | ToolCall;
	arguments_text: string;
}

interface StreamState {
	model: Model;
	compat: AnthropicCompat;
	reply: AssistantMessage;
	emit: Emit;
	signal: AbortSignal | undefined;
	usage_model: Model;
	tokens: Pick<Usage, 'input' | 'output'> & Partial<Usage>;
	open: Map<number, OpenBlock>;
	saw_message_start: boolean;
	saw_message_stop: boolean;
	stop_seen: boolean;
}

export async function anthropic(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	const compat = resolve_compat(model);
	const api_key = resolve_api_key(model, options);
	const retention = resolve_retention(options);
	const cache_control = cache_control_for(compat, retention);

	const session_id =
		retention === 'none' ? undefined : options.sessionId;

	const headers = request_headers(
		model,
		options,
		api_key,
		compat,
		session_id,
	);

	const built = build_body(
		model,
		context,
		options,
		compat,
		cache_control,
		api_key,
	);

	const reply = reply_for(model);

	if (built.provider_thinking_level !== undefined) {
		reply.providerThinkingLevel = built.provider_thinking_level;
	}

	const response = await post_json(
		messages_url(model.baseUrl),
		built.body,
		headers,
		model,
		options,
	);

	const state: StreamState = {
		model,
		compat,
		reply,
		emit,
		signal: options.signal,
		usage_model: model,
		tokens: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
		},
		open: new Map(),
		saw_message_start: false,
		saw_message_stop: false,
		stop_seen: false,
	};

	for await (const frame of sse(response, options.signal)) {
		handle_frame(state, frame.event, frame.data);
	}

	return finish_stream(state);
}

function handle_frame(
	state: StreamState,
	event: string,
	data: string,
): void {
	const raw = data.trim();

	if (raw === '') return;

	if (event === 'error') throw stream_error(raw);

	let payload: unknown;

	try {
		payload = JSON.parse(raw);
	} catch {
		throw new Error(
			`Malformed Anthropic stream event: ${raw.slice(0, 120)}`,
		);
	}

	if (!is_object(payload)) {
		throw new Error(
			`Malformed Anthropic stream event: ${raw.slice(0, 120)}`,
		);
	}

	const type = text_of(payload.type) ?? event;

	switch (type) {
		case 'message_start':
			start_message(state, payload);

			return;
		case 'content_block_start':
			start_block(state, payload);

			return;
		case 'content_block_delta':
			apply_block_delta(state, payload);

			return;
		case 'content_block_stop':
			stop_block(state, payload);

			return;
		case 'message_delta':
			apply_message_delta(state, payload);

			return;
		case 'message_stop':
			state.saw_message_stop = true;

			return;
		default:
			// `ping` and any event a newer API adds.
			return;
	}
}

function start_message(
	state: StreamState,
	payload: WireObject,
): void {
	state.saw_message_start = true;

	const message = is_object(payload.message)
		? payload.message
		: undefined;

	if (message === undefined) return;

	const id = text_of(message.id);

	if (id !== undefined) state.reply.responseId = id;

	const response_model = text_of(message.model);

	if (
		response_model !== undefined &&
		response_model !== state.model.id
	) {
		state.reply.responseModel = response_model;
		state.usage_model = fallback_cost_model(
			state.model,
			state.compat,
			response_model,
		);
	}

	if (is_object(message.usage)) read_usage(state, message.usage);
}

/** Usage of a reply a fallback model answered is priced at that model's rates. */
function fallback_cost_model(
	model: Model,
	compat: AnthropicCompat,
	response_model: string,
): Model {
	const fallback = compat.allowed_fallback_models.find(
		(entry) =>
			entry.provider === model.provider &&
			entry.model === response_model,
	);

	if (fallback?.cost === undefined) return model;

	return { ...model, id: response_model, cost: fallback.cost };
}

function open_block_at(
	state: StreamState,
	index: number,
): OpenBlock | undefined {
	return state.open.get(index);
}

function push_block(
	state: StreamState,
	index: number,
	block: TextContent | ThinkingContent | ToolCall,
	arguments_text = '',
): OpenBlock {
	const open: OpenBlock = {
		content_index: state.reply.content.length,
		block,
		arguments_text,
	};

	state.reply.content.push(block);
	state.open.set(index, open);

	return open;
}

function start_block(state: StreamState, payload: WireObject): void {
	const index = number_of(payload.index) ?? 0;

	const raw_block = is_object(payload.content_block)
		? payload.content_block
		: undefined;

	if (raw_block === undefined) return;

	switch (raw_block.type) {
		case 'text': {
			const open = push_block(state, index, {
				type: 'text',
				text: is_string(raw_block.text) ? raw_block.text : '',
			});

			state.emit({
				type: 'text_start',
				contentIndex: open.content_index,
				partial: state.reply,
			});

			return;
		}

		case 'thinking': {
			const block: ThinkingContent = {
				type: 'thinking',
				thinking: is_string(raw_block.thinking)
					? raw_block.thinking
					: '',
			};

			const signature = raw_block.signature;

			if (is_string(signature) && signature !== '')
				block.thinkingSignature = signature;

			const open = push_block(state, index, block);

			state.emit({
				type: 'thinking_start',
				contentIndex: open.content_index,
				partial: state.reply,
			});

			return;
		}

		case 'redacted_thinking': {
			if (!is_string(raw_block.data)) return;

			const open = push_block(state, index, {
				type: 'thinking',
				thinking: redacted_thinking_text,
				thinkingSignature: raw_block.data,
				redacted: true,
			});

			state.emit({
				type: 'thinking_start',
				contentIndex: open.content_index,
				partial: state.reply,
			});

			return;
		}

		case 'tool_use': {
			const input = raw_block.input;

			const open = push_block(
				state,
				index,
				{
					type: 'toolCall',
					id: is_string(raw_block.id) ? raw_block.id : '',
					name: is_string(raw_block.name) ? raw_block.name : '',
					// SAFETY: a stream frame is parsed JSON, so a non-array
					// object here holds JSON values only.
					arguments: is_object(input)
						? (input as ToolCall['arguments'])
						: {},
				},
				'',
			);

			state.emit({
				type: 'toolcall_start',
				contentIndex: open.content_index,
				partial: state.reply,
			});

			return;
		}

		default:
			// A block type this adapter does not know, such as a fallback notice.
			return;
	}
}

function apply_block_delta(
	state: StreamState,
	payload: WireObject,
): void {
	const index = number_of(payload.index) ?? 0;
	const open = open_block_at(state, index);
	const delta = is_object(payload.delta) ? payload.delta : undefined;

	if (open === undefined || delta === undefined) return;

	switch (delta.type) {
		case 'text_delta': {
			if (open.block.type !== 'text') return;

			const text = text_of(delta.text);

			if (text === undefined) return;

			open.block.text += text;
			state.emit({
				type: 'text_delta',
				contentIndex: open.content_index,
				delta: text,
				partial: state.reply,
			});

			return;
		}

		case 'thinking_delta': {
			if (open.block.type !== 'thinking') return;

			const thinking = text_of(delta.thinking);

			if (thinking === undefined) return;

			open.block.thinking += thinking;
			state.emit({
				type: 'thinking_delta',
				contentIndex: open.content_index,
				delta: thinking,
				partial: state.reply,
			});

			return;
		}

		case 'signature_delta': {
			if (open.block.type !== 'thinking') return;

			const signature = delta.signature;

			if (!is_string(signature)) return;

			open.block.thinkingSignature =
				(open.block.thinkingSignature ?? '') + signature;

			return;
		}

		case 'input_json_delta': {
			if (open.block.type !== 'toolCall') return;

			const partial_json = text_of(delta.partial_json);

			if (partial_json === undefined) return;

			open.arguments_text += partial_json;

			const partial = partial_arguments(open.arguments_text);

			if (partial !== undefined) open.block.arguments = partial;

			state.emit({
				type: 'toolcall_delta',
				contentIndex: open.content_index,
				delta: partial_json,
				partial: state.reply,
			});

			return;
		}

		default:
			// `citations_delta` and any delta a newer API adds.
			return;
	}
}

function stop_block(state: StreamState, payload: WireObject): void {
	const index = number_of(payload.index) ?? 0;
	const open = open_block_at(state, index);

	if (open === undefined) return;

	state.open.delete(index);

	if (open.block.type === 'text') {
		state.emit({
			type: 'text_end',
			contentIndex: open.content_index,
			content: open.block.text,
			partial: state.reply,
		});

		return;
	}

	if (open.block.type === 'thinking') {
		state.emit({
			type: 'thinking_end',
			contentIndex: open.content_index,
			content: open.block.thinking,
			partial: state.reply,
		});

		return;
	}

	const text = open.arguments_text.trim();

	if (text !== '') {
		try {
			open.block.arguments = parse_args(text);
		} catch (error) {
			const message =
				error instanceof Error ? error.message : String(error);

			open.block.arguments = {};
			open.block.argumentsError = `${message}\n\nReceived arguments:\n${open.arguments_text}`;
		}
	}

	state.emit({
		type: 'toolcall_end',
		contentIndex: open.content_index,
		toolCall: open.block,
		partial: state.reply,
	});
}

function apply_message_delta(
	state: StreamState,
	payload: WireObject,
): void {
	const delta = is_object(payload.delta) ? payload.delta : undefined;
	const stop_reason = text_of(delta?.stop_reason);

	if (stop_reason !== undefined) {
		state.reply.rawStopReason = stop_reason;
		state.stop_seen = true;

		const mapped = map_stop_reason(
			stop_reason,
			is_object(delta?.stop_details) ? delta.stop_details : undefined,
		);

		if (mapped.error !== undefined) {
			state.reply.stopReason = 'error';
			state.reply.errorMessage = mapped.error;
		} else if (mapped.stop !== undefined) {
			state.reply.stopReason = mapped.stop;
		}
	}

	if (is_object(payload.usage)) read_usage(state, payload.usage);
}

function read_usage(state: StreamState, usage: WireObject): void {
	const input = number_of(usage.input_tokens);

	if (input !== undefined) state.tokens.input = input;

	const output = number_of(usage.output_tokens);

	if (output !== undefined) state.tokens.output = output;

	const cache_read = number_of(usage.cache_read_input_tokens);

	if (cache_read !== undefined) state.tokens.cacheRead = cache_read;

	const cache_write = number_of(usage.cache_creation_input_tokens);

	if (cache_write !== undefined)
		state.tokens.cacheWrite = cache_write;

	const creation = is_object(usage.cache_creation)
		? usage.cache_creation
		: undefined;

	const hour =
		creation === undefined
			? undefined
			: number_of(creation.ephemeral_1h_input_tokens);

	if (hour !== undefined) state.tokens.cacheWrite1h = hour;

	const details = is_object(usage.output_tokens_details)
		? usage.output_tokens_details
		: undefined;

	const reasoning =
		details === undefined
			? undefined
			: number_of(details.thinking_tokens);

	if (reasoning !== undefined) state.tokens.reasoning = reasoning;

	set_usage(state.reply, state.usage_model, state.tokens);
}

function finish_stream(state: StreamState): AssistantMessage {
	if (state.signal !== undefined && state.signal.aborted)
		throw abort_error(state.signal);

	if (state.saw_message_start && !state.saw_message_stop)
		throw new Error('Anthropic stream ended before message_stop');

	if (!state.stop_seen)
		throw new Error('Anthropic stream ended without a stop reason');

	if (state.reply.stopReason === 'error')
		throw new Error(
			state.reply.errorMessage ??
				'Anthropic returned an error stop reason',
		);

	return state.reply;
}

function stream_error(raw: string): Error {
	try {
		const payload: unknown = JSON.parse(raw);

		if (is_object(payload)) {
			const error = is_object(payload.error)
				? payload.error
				: undefined;

			const message = text_of(error?.message ?? payload.message);

			return new ProviderResponseError(
				message ?? 'Anthropic stream error',
				payload,
			);
		}
	} catch {
		// Not JSON: report the data as sent.
	}

	return new Error(raw.slice(0, 300));
}

interface MappedStop {
	stop?: 'stop' | 'length' | 'toolUse';
	error?: string;
}

function map_stop_reason(
	reason: string,
	details: WireObject | undefined,
): MappedStop {
	switch (reason) {
		case 'end_turn':
			return { stop: 'stop' };
		case 'max_tokens':
			return { stop: 'length' };
		case 'tool_use':
			return { stop: 'toolUse' };
		case 'pause_turn':
			return { stop: 'stop' };
		case 'stop_sequence':
			return { stop: 'stop' };
		case 'refusal': {
			const explanation = text_of(details?.explanation);

			return {
				error:
					explanation ?? 'The model refused to complete the request',
			};
		}

		case 'sensitive':
			return { error: 'Provider stopped with: sensitive' };
		default:
			// A stop reason this adapter cannot honour must not read as success.
			throw new Error(`Unhandled Anthropic stop reason: ${reason}`);
	}
}

// ---------------------------------------------------------------------------
// Text and argument helpers
// ---------------------------------------------------------------------------

/** The longest prefix of a JSON object that closes into valid JSON; for live display. */
function partial_arguments(
	text: string,
): ToolCall['arguments'] | undefined {
	const direct = parse_object(text);

	if (direct !== undefined) return direct;

	const closed = close_open_json(text);

	if (closed === undefined || closed === text) return undefined;

	return parse_object(closed);
}

function parse_object(
	text: string,
): ToolCall['arguments'] | undefined {
	try {
		const value: unknown = JSON.parse(text);

		// SAFETY: tool argument text is parsed JSON, so a non-array object
		// holds JSON values only.
		return is_object(value)
			? (value as ToolCall['arguments'])
			: undefined;
	} catch {
		return undefined;
	}
}

function close_open_json(text: string): string | undefined {
	const open: string[] = [];
	let in_string = false;
	let escaped = false;

	for (const character of text) {
		if (in_string) {
			if (escaped) {
				escaped = false;
				continue;
			}

			if (character === '\\') {
				escaped = true;
				continue;
			}

			if (character === '"') in_string = false;
			continue;
		}

		if (character === '"') {
			in_string = true;
			continue;
		}

		if (character === '{' || character === '[') {
			open.push(character);
			continue;
		}

		if (character === '}' || character === ']') open.pop();
	}

	if (escaped) return undefined;

	let closed = in_string ? `${text}"` : text;

	for (let index = open.length - 1; index >= 0; index--)
		closed += open[index] === '{' ? '}' : ']';

	return closed;
}

/** Replace lone surrogates, which a provider rejects and JSON may still carry. */
function sanitize_surrogates(text: string): string {
	let out = '';

	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);

		if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(index + 1);

			if (next >= 0xdc00 && next <= 0xdfff) {
				out += text[index] + text[index + 1];
				index++;
			} else {
				out += '\ufffd';
			}

			continue;
		}

		if (code >= 0xdc00 && code <= 0xdfff) {
			out += '\ufffd';
			continue;
		}

		out += text[index];
	}

	return out;
}

function abort_error(signal: AbortSignal): Error {
	if (signal.reason instanceof Error) return signal.reason;

	const error = new Error('Request was aborted');

	error.name = 'AbortError';

	return error;
}
