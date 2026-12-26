/**
 * OpenAI Chat Completions adapter (`openai-completions`).
 *
 * Owns the request conversion and the SSE stream reader for every
 * OpenAI-compatible host: message/tool/image replay, prompt-cache fields,
 * Anthropic-style cache_control for OpenRouter Anthropic routes, the
 * provider-specific thinking formats, tool-call argument assembly and usage
 * accounting. `make_stream` owns `start`/`done`/`error`.
 *
 * Compatibility settings are read from `model.compat` (existing camelCase
 * keys) and defaulted from provider/host facts that are visible in the model
 * catalog. A flag the catalog does not set keeps the detected default.
 */
import * as v from 'valibot';

import { azure_base_url, azure_deployment } from './azure.ts';
import {
	clamp_thinking_level,
	openai_tool_schema,
} from './helpers.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	ImageContent,
	JsonObject,
	Message,
	Model,
	ModelThinkingLevel,
	SimpleStreamOptions,
	TextContent,
	ThinkingBudgets,
	ThinkingContent,
	Tool,
	ToolCall,
	ToolResultMessage,
	UserMessage,
} from './types.ts';
import {
	parse_args,
	post_json,
	reply_for,
	set_usage,
	sse,
} from './wire.ts';
import {
	is_boolean,
	is_number,
	is_object,
	is_string,
	number_of,
	text_of,
	wire_object,
	type WireObject,
} from './wire-values.ts';

// ---------------------------------------------------------------------------
// Facts and defaults
// ---------------------------------------------------------------------------

/** Plain-text reasoning fields, in the order the stream prefers them. */
const reasoning_content_fields = [
	'reasoning_content',
	'reasoning',
	'reasoning_text',
] as const;

/** Membership test for those fields, kept separate from the ordered tuple. */
const reasoning_fields: ReadonlySet<string> = new Set(
	reasoning_content_fields,
);

/** OpenAI's limit on a tool call id, applied when replaying to `openai`. */
const max_tool_call_id_length = 40;

/** OpenAI's limit on `prompt_cache_key`. */
const max_prompt_cache_key_length = 64;

/** Tokens always left for the answer when a thinking budget shares the ceiling. */
const minimum_answer_tokens = 1024;

type ThinkingBudgetLevel = keyof ThinkingBudgets;

const default_thinking_budgets: Record<ThinkingBudgetLevel, number> =
	{
		minimal: 1024,
		low: 2048,
		medium: 8192,
		high: 16384,
	};

const user_image_placeholder =
	'(image omitted: model does not support images)';

const tool_image_placeholder =
	'(tool image omitted: model does not support images)';

const tool_image_caption = 'Attached image(s) from tool result:';
const tool_result_bridge = 'I have processed the tool results.';
const no_tool_output = '(no tool output)';
const tool_output_image_only = '(see attached image)';
const no_result_provided = 'No result provided';

interface CompatSettings {
	supports_store: boolean;
	supports_developer_role: boolean;
	supports_reasoning_effort: boolean;
	supports_usage_in_streaming: boolean;
	supports_finish_reason: boolean;
	max_tokens_field: string;
	requires_tool_result_name: boolean;
	requires_assistant_after_tool_result: boolean;
	requires_non_null_assistant_content: boolean;
	requires_tools_with_tool_history: boolean;
	requires_thinking_as_text: boolean;
	requires_reasoning_content_on_assistant_messages: boolean;
	thinking_format: string;
	chat_template_args: WireObject;
	supports_thinking_token_budget: boolean;
	thinking_token_budget_field: string | undefined;
	supports_strict_mode: boolean;
	supports_mid_convo_tool_additions: boolean;
	cache_control_format: string | undefined;
	send_session_affinity_headers: boolean;
	session_affinity_format: string;
	supports_long_cache_retention: boolean;
	prompt_cache_key_mode: string;
	vllm_priority: string | undefined;
	zai_tool_stream: boolean;
	openrouter_routing: WireObject | undefined;
	vercel_gateway_routing: WireObject | undefined;
}

function nested_number(
	source: WireObject,
	parent: string,
	child: string,
): number | undefined {
	const container = source[parent];

	return is_object(container)
		? number_of(container[child])
		: undefined;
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

function object_override(
	source: WireObject,
	key: string,
): WireObject | undefined {
	const value = source[key];

	return is_object(value) ? value : undefined;
}

/**
 * Defaults for one host. Detection uses the provider id and the request host,
 * the two facts every catalog entry carries; `model.compat` overrides them.
 */
function detect_compat(model: Model): CompatSettings {
	const provider = model.provider;
	const host = model.baseUrl.toLowerCase();

	const is_zai =
		provider === 'zai' ||
		provider === 'zai-coding-cn' ||
		host.includes('api.z.ai') ||
		host.includes('open.bigmodel.cn');

	const is_together =
		provider === 'together' || host.includes('api.together.');

	const is_moonshot =
		provider === 'moonshotai' ||
		provider === 'moonshotai-cn' ||
		host.includes('api.moonshot.');

	const is_openrouter =
		provider === 'openrouter' || host.includes('openrouter.ai');

	const is_cloudflare_workers =
		provider === 'cloudflare-workers-ai' ||
		host.includes('api.cloudflare.com');

	const is_cloudflare_gateway =
		provider === 'cloudflare-ai-gateway' ||
		host.includes('gateway.ai.cloudflare.com');

	const is_nvidia =
		provider === 'nvidia' ||
		host.includes('integrate.api.nvidia.com');

	const is_ant_ling =
		provider === 'ant-ling' || host.includes('api.ant-ling.com');

	const is_cerebras =
		provider === 'cerebras' || host.includes('cerebras.ai');

	const is_deepseek =
		provider === 'deepseek' || host.includes('deepseek.com');

	const is_xai = provider === 'xai' || host.includes('api.x.ai');

	const is_openai =
		provider === 'openai' || host.includes('api.openai.com');

	const is_non_standard =
		is_nvidia ||
		is_cerebras ||
		is_xai ||
		is_together ||
		is_deepseek ||
		is_zai ||
		is_moonshot ||
		provider === 'opencode' ||
		host.includes('opencode.ai') ||
		host.includes('chutes.ai') ||
		is_cloudflare_workers ||
		is_cloudflare_gateway ||
		is_ant_ling;

	const use_max_tokens =
		host.includes('chutes.ai') ||
		is_deepseek ||
		is_moonshot ||
		is_cloudflare_gateway ||
		is_together ||
		is_nvidia ||
		is_ant_ling ||
		is_zai;

	const thinking_format =
		is_deepseek || is_ant_ling
			? 'deepseek'
			: is_zai
				? 'zai'
				: is_together
					? 'together'
					: is_openrouter
						? 'openrouter'
						: 'openai';

	return {
		supports_store: !is_non_standard,
		supports_developer_role: is_openai,
		supports_reasoning_effort: !(
			is_xai ||
			is_zai ||
			is_moonshot ||
			is_together ||
			is_cloudflare_gateway ||
			is_nvidia ||
			is_ant_ling
		),
		supports_usage_in_streaming: true,
		supports_finish_reason: true,
		max_tokens_field: use_max_tokens
			? 'max_tokens'
			: 'max_completion_tokens',
		requires_tool_result_name: false,
		requires_assistant_after_tool_result: false,
		requires_non_null_assistant_content: false,
		requires_tools_with_tool_history: false,
		requires_thinking_as_text: false,
		requires_reasoning_content_on_assistant_messages: is_deepseek,
		thinking_format,
		chat_template_args: {},
		supports_thinking_token_budget: false,
		thinking_token_budget_field: undefined,
		supports_strict_mode: false,
		supports_mid_convo_tool_additions: false,
		cache_control_format:
			provider === 'openrouter' && model.id.startsWith('anthropic/')
				? 'anthropic'
				: undefined,
		send_session_affinity_headers: is_openrouter,
		session_affinity_format: is_openrouter ? 'openrouter' : 'openai',
		supports_long_cache_retention: !(
			is_together ||
			is_cloudflare_workers ||
			is_cloudflare_gateway ||
			is_nvidia ||
			is_ant_ling
		),
		prompt_cache_key_mode: 'auto',
		vllm_priority: undefined,
		zai_tool_stream: false,
		openrouter_routing: undefined,
		vercel_gateway_routing: undefined,
	};
}

/** Detected defaults, with every `model.compat` flag this adapter reads applied over them. */
function resolve_compat(model: Model): CompatSettings {
	const detected = detect_compat(model);
	const declared = model.compat ?? {};

	const thinking_format =
		string_override(
			declared,
			'thinkingFormat',
			detected.thinking_format,
		) ?? detected.thinking_format;

	return {
		supports_store: boolean_override(
			declared,
			'supportsStore',
			detected.supports_store,
		),
		supports_developer_role: boolean_override(
			declared,
			'supportsDeveloperRole',
			detected.supports_developer_role,
		),
		supports_reasoning_effort: boolean_override(
			declared,
			'supportsReasoningEffort',
			detected.supports_reasoning_effort,
		),
		supports_usage_in_streaming: boolean_override(
			declared,
			'supportsUsageInStreaming',
			detected.supports_usage_in_streaming,
		),
		supports_finish_reason: boolean_override(
			declared,
			'supportsFinishReason',
			detected.supports_finish_reason,
		),
		max_tokens_field:
			string_override(
				declared,
				'maxTokensField',
				detected.max_tokens_field,
			) ?? detected.max_tokens_field,
		requires_tool_result_name: boolean_override(
			declared,
			'requiresToolResultName',
			detected.requires_tool_result_name,
		),
		requires_assistant_after_tool_result: boolean_override(
			declared,
			'requiresAssistantAfterToolResult',
			detected.requires_assistant_after_tool_result,
		),
		requires_non_null_assistant_content: boolean_override(
			declared,
			'requiresNonNullAssistantContent',
			detected.requires_non_null_assistant_content,
		),
		requires_tools_with_tool_history: boolean_override(
			declared,
			'requiresToolsWithToolHistory',
			detected.requires_tools_with_tool_history,
		),
		requires_thinking_as_text: boolean_override(
			declared,
			'requiresThinkingAsText',
			detected.requires_thinking_as_text,
		),
		requires_reasoning_content_on_assistant_messages:
			boolean_override(
				declared,
				'requiresReasoningContentOnAssistantMessages',
				detected.requires_reasoning_content_on_assistant_messages,
			),
		// The catalog keeps `ant-ling` as a spelling of the deepseek format.
		thinking_format:
			thinking_format === 'ant-ling' ? 'deepseek' : thinking_format,
		chat_template_args:
			object_override(declared, 'chatTemplateArgs') ??
			detected.chat_template_args,
		supports_thinking_token_budget: boolean_override(
			declared,
			'supportsThinkingTokenBudget',
			detected.supports_thinking_token_budget,
		),
		thinking_token_budget_field: string_override(
			declared,
			'thinkingTokenBudgetField',
			detected.thinking_token_budget_field,
		),
		supports_strict_mode: boolean_override(
			declared,
			'supportsStrictMode',
			detected.supports_strict_mode,
		),
		supports_mid_convo_tool_additions: boolean_override(
			declared,
			'supportsMidConvoToolAdditions',
			detected.supports_mid_convo_tool_additions,
		),
		cache_control_format: string_override(
			declared,
			'cacheControlFormat',
			detected.cache_control_format,
		),
		send_session_affinity_headers: boolean_override(
			declared,
			'sendSessionAffinityHeaders',
			detected.send_session_affinity_headers,
		),
		session_affinity_format:
			string_override(
				declared,
				'sessionAffinityFormat',
				detected.session_affinity_format,
			) ?? detected.session_affinity_format,
		supports_long_cache_retention: boolean_override(
			declared,
			'supportsLongCacheRetention',
			detected.supports_long_cache_retention,
		),
		prompt_cache_key_mode:
			string_override(
				declared,
				'promptCacheKeyMode',
				detected.prompt_cache_key_mode,
			) ?? detected.prompt_cache_key_mode,
		vllm_priority: string_override(
			declared,
			'vllmPriority',
			detected.vllm_priority,
		),
		zai_tool_stream: boolean_override(
			declared,
			'zaiToolStream',
			detected.zai_tool_stream,
		),
		openrouter_routing:
			object_override(declared, 'openRouterRouting') ??
			detected.openrouter_routing,
		vercel_gateway_routing:
			object_override(declared, 'vercelGatewayRouting') ??
			detected.vercel_gateway_routing,
	};
}

// ---------------------------------------------------------------------------
// Request
// ---------------------------------------------------------------------------

function chat_completions_url(base_url: string): string {
	return `${base_url.replace(/\/+$/, '')}/chat/completions`;
}

/**
 * The caller's key, or an empty string when the caller supplies its own
 * `authorization` header: the SDKs send a placeholder there, we send none.
 */
function resolve_api_key(
	model: Model,
	options: SimpleStreamOptions,
): string {
	if (options.apiKey !== undefined && options.apiKey !== '')
		return options.apiKey;

	for (const [name, value] of Object.entries(options.headers ?? {})) {
		const lowered = name.toLowerCase();

		if (
			(lowered === 'authorization' ||
				lowered === 'cf-aig-authorization') &&
			value !== null &&
			value.trim() !== ''
		)
			return '';
	}

	throw new Error(`No API key for provider: ${model.provider}`);
}

function resolve_cache_retention(
	options: SimpleStreamOptions,
): 'none' | 'short' | 'long' {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	return options.env?.PI_CACHE_RETENTION === 'long'
		? 'long'
		: 'short';
}

function supports_prompt_cache_key(
	model: Model,
	compat: CompatSettings,
	retention: string,
): boolean {
	if (compat.prompt_cache_key_mode === 'enabled') return true;

	if (compat.prompt_cache_key_mode !== 'auto') return false;

	return (
		model.baseUrl.includes('api.openai.com') ||
		(retention === 'long' && compat.supports_long_cache_retention)
	);
}

/** Outgoing request headers, keyed by lowercase name. */
interface RequestHeaders {
	[name: string]: string;
}

function request_headers(
	model: Model,
	options: SimpleStreamOptions,
	api_key: string,
	compat: CompatSettings,
	session_id: string | undefined,
): RequestHeaders {
	const headers: RequestHeaders = {
		accept: 'text/event-stream',
	};

	if (api_key !== '') headers.authorization = `Bearer ${api_key}`;

	if (
		session_id !== undefined &&
		compat.send_session_affinity_headers
	) {
		if (compat.session_affinity_format === 'openrouter') {
			headers['x-session-id'] = session_id;
		} else {
			headers.session_id = session_id;
			headers['x-client-request-id'] = session_id;
			headers['x-session-affinity'] = session_id;
		}
	}

	// `post_json` merges `model.headers`, then `options.headers` over mine.
	return headers;
}

function build_body(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	compat: CompatSettings,
	retention: 'none' | 'short' | 'long',
	session_id: string | undefined,
): WireObject {
	const messages = convert_messages(model, context, compat);

	const body: WireObject = {
		model:
			model.provider === 'azure'
				? azure_deployment(model, options)
				: model.id,
		messages,
		stream: true,
	};

	if (compat.supports_usage_in_streaming)
		body.stream_options = { include_usage: true };

	if (compat.supports_store) body.store = false;

	if (
		session_id !== undefined &&
		supports_prompt_cache_key(model, compat, retention)
	) {
		body.prompt_cache_key = clamp_prompt_cache_key(session_id);
	}

	if (retention === 'long' && compat.supports_long_cache_retention)
		body.prompt_cache_retention = '24h';

	if (options.maxTokens !== undefined && options.maxTokens > 0)
		body[compat.max_tokens_field] = options.maxTokens;

	if (options.temperature !== undefined)
		body.temperature = options.temperature;

	const tools = request_tools(context);

	if (tools.length > 0) {
		body.tools = convert_tools(tools, compat);

		if (compat.zai_tool_stream) body.tool_stream = true;
	} else if (
		compat.requires_tools_with_tool_history &&
		has_tool_history(messages)
	) {
		body.tools = [];
	}

	if (options.toolChoice !== undefined)
		body.tool_choice = options.toolChoice;

	apply_thinking(body, model, options, compat);
	apply_routing(body, compat);
	apply_sampling(body, model, options);

	if (
		retention !== 'none' &&
		compat.cache_control_format === 'anthropic'
	) {
		const cache_control: WireObject = { type: 'ephemeral' };

		if (retention === 'long' && compat.supports_long_cache_retention)
			cache_control.ttl = '1h';

		apply_cache_control(body, cache_control);
	}

	return body;
}

/**
 * Tools for this request: `Context.tools`, plus the `toolsAdded` a system
 * message declares (that is the shape `normalize_context` produces). A later
 * declaration of the same name replaces the earlier one.
 */
function request_tools(context: Context): Tool[] {
	const tools: Tool[] = [...(context.tools ?? [])];

	for (const message of context.messages) {
		if (message.role !== 'system') continue;

		const added = message.toolsAdded ?? [];

		for (const tool of added) {
			const existing = tools.findIndex(
				(candidate) => candidate.name === tool.name,
			);

			if (existing === -1) tools.push(tool);
			else tools[existing] = tool;
		}
	}

	return tools;
}

function has_tool_history(messages: WireObject[]): boolean {
	for (const message of messages) {
		if (message.role === 'tool') return true;

		if (
			message.role === 'assistant' &&
			Array.isArray(message.tool_calls)
		)
			return true;
	}

	return false;
}

function convert_tools(
	tools: Tool[],
	compat: CompatSettings,
): WireObject[] {
	return tools.map((tool) => ({
		type: 'function',
		function: {
			name: tool.name,
			description: tool.description,
			...openai_tool_schema(tool, compat.supports_strict_mode),
		},
	}));
}

function clamp_prompt_cache_key(key: string): string {
	const characters = Array.from(key);

	return characters.length <= max_prompt_cache_key_length
		? key
		: characters.slice(0, max_prompt_cache_key_length).join('');
}

/** Map our thinking level to what this host accepts, and send it in the host's own format. */
function apply_thinking(
	body: WireObject,
	model: Model,
	options: SimpleStreamOptions,
	compat: CompatSettings,
): void {
	if (!model.reasoning) return;

	const level = clamp_thinking_level(
		model,
		options.reasoning ?? 'off',
	);

	const enabled = level !== 'off';
	const mapped = model.thinkingLevelMap?.[level];

	const effort = enabled
		? is_string(mapped)
			? mapped
			: level
		: undefined;

	const off_value = model.thinkingLevelMap?.off;

	const effort_string = is_string(effort) ? effort : undefined;

	const budget = thinking_budget(level, options);

	switch (compat.thinking_format) {
		case 'zai': {
			body.thinking = enabled
				? { type: 'enabled', clear_thinking: false }
				: { type: 'disabled' };

			if (
				effort_string !== undefined &&
				compat.supports_reasoning_effort
			)
				body.reasoning_effort = effort_string;
			break;
		}

		case 'qwen': {
			body.enable_thinking = enabled;

			if (
				effort_string !== undefined &&
				compat.supports_reasoning_effort
			)
				body.reasoning_effort = effort_string;
			break;
		}

		case 'qwen-chat-template': {
			body.chat_template_kwargs = {
				enable_thinking: enabled,
				preserve_thinking: true,
			};
			break;
		}

		case 'chat-template': {
			const values = chat_template_values(
				model,
				enabled,
				effort_string,
				compat.chat_template_args,
				budget,
			);

			if (values !== undefined) body.chat_template_kwargs = values;
			break;
		}

		case 'baseten': {
			const values = chat_template_values(
				model,
				enabled,
				effort_string,
				compat.chat_template_args,
				budget,
			);

			if (values !== undefined) body.chat_template_args = values;

			if (compat.supports_reasoning_effort) {
				const chosen = effect_choice(
					enabled,
					effort_string,
					off_value,
				);

				if (chosen !== undefined) body.reasoning_effort = chosen;
			}

			break;
		}

		case 'deepseek': {
			if (enabled) body.thinking = { type: 'enabled' };
			else if (off_value !== null)
				body.thinking = { type: 'disabled' };

			if (
				effort_string !== undefined &&
				compat.supports_reasoning_effort
			)
				body.reasoning_effort = effort_string;
			break;
		}

		case 'openrouter': {
			if (enabled)
				body.reasoning = { effort: effort_string ?? level };
			else if (off_value !== null)
				body.reasoning = {
					effort: is_string(off_value) ? off_value : 'none',
				};
			break;
		}

		case 'together': {
			body.reasoning = { enabled };

			if (
				effort_string !== undefined &&
				compat.supports_reasoning_effort
			)
				body.reasoning_effort = effort_string;
			break;
		}

		case 'string-thinking': {
			if (enabled) body.thinking = effort_string;
			else if (off_value !== null)
				body.thinking = is_string(off_value) ? off_value : 'none';
			break;
		}

		default: {
			if (compat.supports_reasoning_effort) {
				const chosen = effect_choice(
					enabled,
					effort_string,
					off_value,
				);

				if (chosen !== undefined) body.reasoning_effort = chosen;
			}
		}
	}

	const budget_field =
		compat.thinking_token_budget_field ??
		(compat.supports_thinking_token_budget
			? 'thinking_token_budget'
			: undefined);

	if (budget_field !== undefined && enabled && budget !== undefined) {
		const ceiling =
			number_of(body[compat.max_tokens_field]) ?? model.maxTokens;

		const capped = Math.min(
			budget,
			Math.max(0, ceiling - minimum_answer_tokens),
		);

		if (capped > 0) body[budget_field] = capped;
	}
}

/** The value to name the current effort: the mapped one, else the level's off value. */
function effect_choice(
	enabled: boolean,
	effort: string | undefined,
	off_value: string | null | undefined,
): string | undefined {
	if (enabled) return effort;

	return off_value ?? undefined;
}

function thinking_budget(
	level: ModelThinkingLevel,
	options: SimpleStreamOptions,
): number | undefined {
	if (level === 'off') return undefined;

	const effective: ThinkingBudgetLevel =
		level === 'xhigh' || level === 'max' ? 'high' : level;

	const configured = options.thinkingBudgets?.[effective];

	return configured ?? default_thinking_budgets[effective];
}

/** One `chatTemplateArgs` value: a JSON scalar, or a `$var` template object. */
const chat_template_arg = v.union([
	v.string(),
	v.number(),
	v.boolean(),
	v.null(),
	v.looseObject({}),
]);

type ChatTemplateArg = v.InferOutput<typeof chat_template_arg>;

/** Resolve `chatTemplateKwargs`-style templates for the current level. */
function chat_template_values(
	model: Model,
	enabled: boolean,
	effort: string | undefined,
	values: WireObject,
	budget: number | undefined,
): WireObject | undefined {
	const resolved: WireObject = {};

	for (const [key, value] of Object.entries(values)) {
		const arg = v.safeParse(chat_template_arg, value);

		// An array is not a template argument and passes through untouched.
		const chosen = arg.success
			? resolve_chat_template_value(
					model,
					enabled,
					effort,
					arg.output,
					budget,
				)
			: value;

		if (chosen !== undefined) resolved[key] = chosen;
	}

	return Object.keys(resolved).length > 0 ? resolved : undefined;
}

function resolve_chat_template_value(
	model: Model,
	enabled: boolean,
	effort: string | undefined,
	value: ChatTemplateArg,
	budget: number | undefined,
): ChatTemplateArg | undefined {
	const template = v.safeParse(wire_object, value);

	if (!template.success) return value;

	const settings = template.output;

	if (!enabled && settings.omitWhenOff === true) return undefined;

	if (settings.$var === 'thinking.enabled') return enabled;

	if (settings.$var === 'thinking.budget') return budget;

	return effort ?? model.thinkingLevelMap?.off ?? undefined;
}

function apply_routing(
	body: WireObject,
	compat: CompatSettings,
): void {
	if (compat.openrouter_routing !== undefined)
		body.provider = compat.openrouter_routing;

	if (compat.vllm_priority !== undefined)
		body.priority = compat.vllm_priority;

	const routing = compat.vercel_gateway_routing;

	if (routing === undefined) return;
	const only = routing.only;
	const order = routing.order;

	if (!Array.isArray(only) && !Array.isArray(order)) return;

	const gateway: WireObject = {};

	if (Array.isArray(only)) gateway.only = only;

	if (Array.isArray(order)) gateway.order = order;
	body.providerOptions = { gateway };
}

/** Model and per-request sampling parameters win over the named request fields. */
function apply_sampling(
	body: WireObject,
	model: Model,
	options: SimpleStreamOptions,
): void {
	const level = clamp_thinking_level(
		model,
		options.reasoning ?? 'off',
	);

	const by_level = model.samplingParamsByThinkingLevel?.[level];

	const merged: WireObject = {
		...model.samplingParams,
		...by_level,
		...options.samplingParams,
	};

	if (Object.keys(merged).length > 0) Object.assign(body, merged);
}

/** Anthropic-style prompt caching on an OpenAI-compatible route: mark the tail. */
function apply_cache_control(
	body: WireObject,
	cache_control: WireObject,
): void {
	const messages = body.messages;

	if (!Array.isArray(messages)) return;

	mark_instruction_message(messages, cache_control);
	const tools = body.tools;

	if (Array.isArray(tools) && tools.length > 0) {
		const last = tools[tools.length - 1];

		if (is_object(last)) last.cache_control = cache_control;
	}

	for (let index = messages.length - 1; index >= 0; index--) {
		const message = messages[index];

		if (
			is_object(message) &&
			(message.role === 'user' ||
				message.role === 'assistant' ||
				message.role === 'tool')
		) {
			if (mark_text_content(message, cache_control)) return;
		}
	}
}

function mark_instruction_message(
	messages: unknown[],
	cache_control: WireObject,
): void {
	for (const message of messages) {
		if (
			is_object(message) &&
			(message.role === 'system' || message.role === 'developer')
		) {
			mark_text_content(message, cache_control);

			return;
		}
	}
}

function mark_text_content(
	message: WireObject,
	cache_control: WireObject,
): boolean {
	const content = message.content;

	if (is_string(content)) {
		if (content.length === 0) return false;
		message.content = [
			{ type: 'text', text: content, cache_control },
		];

		return true;
	}

	if (!Array.isArray(content)) return false;

	for (let index = content.length - 1; index >= 0; index--) {
		const part = content[index];

		if (is_object(part) && part.type === 'text') {
			part.cache_control = cache_control;

			return true;
		}
	}

	return false;
}

// ---------------------------------------------------------------------------
// Transcript conversion
// ---------------------------------------------------------------------------

function convert_messages(
	model: Model,
	context: Context,
	compat: CompatSettings,
): WireObject[] {
	const instruction_role =
		model.reasoning && compat.supports_developer_role
			? 'developer'
			: 'system';

	const transcript = transform_messages(
		with_system_prompt(context),
		model,
	);

	const params: WireObject[] = [];
	let last_role: string | undefined;

	for (let index = 0; index < transcript.length; index++) {
		const message = transcript[index];

		// Some hosts reject a user turn straight after tool results.
		if (
			compat.requires_assistant_after_tool_result &&
			last_role === 'toolResult' &&
			message.role === 'user'
		) {
			params.push({ role: 'assistant', content: tool_result_bridge });
		}

		if (message.role === 'system') {
			// Hosts that accept a later tool declaration (Kimi-style) get it in place;
			// every declaration also counts toward the request's tools.
			const added = message.toolsAdded ?? [];

			if (
				index > 0 &&
				compat.supports_mid_convo_tool_additions &&
				added.length > 0
			) {
				params.push({
					role: 'system',
					tools: convert_tools(added, compat),
				});
			}

			const text = system_text(message.content);

			if (text.length > 0)
				params.push({
					role: instruction_role,
					content: sanitize_surrogates(text),
				});
			last_role = 'system';
			continue;
		}

		if (message.role === 'user') {
			const content = user_content(message.content);

			if (content === undefined) continue;
			params.push({ role: 'user', content });
			last_role = 'user';
			continue;
		}

		if (message.role === 'assistant') {
			const wire = assistant_message(message, compat, model);

			if (wire !== undefined) params.push(wire);
			last_role = 'assistant';
			continue;
		}

		// Tool results: one `tool` message each, with images moved to a user turn.
		const images: WireObject[] = [];
		let cursor = index;

		for (; cursor < transcript.length; cursor++) {
			const entry = transcript[cursor];

			if (entry.role !== 'toolResult') break;

			const result = entry;

			const text = result.content
				.filter(
					(block): block is TextContent => block.type === 'text',
				)
				.map((block) => block.text)
				.join('\n');

			const has_images = result.content.some(
				(block) => block.type === 'image',
			);

			const body =
				text.trim().length > 0
					? text
					: has_images
						? tool_output_image_only
						: no_tool_output;

			const wire: WireObject = {
				role: 'tool',
				content: sanitize_surrogates(body),
				tool_call_id: result.toolCallId,
			};

			if (compat.requires_tool_result_name && result.toolName !== '')
				wire.name = result.toolName;
			params.push(wire);

			if (has_images && model.input.includes('image'))
				for (const part of image_parts(result.content))
					images.push(part);
		}

		index = cursor - 1;

		if (images.length > 0) {
			if (compat.requires_assistant_after_tool_result)
				params.push({
					role: 'assistant',
					content: tool_result_bridge,
				});
			params.push({
				role: 'user',
				content: [
					{ type: 'text', text: tool_image_caption },
					...images,
				],
			});
			last_role = 'user';
			continue;
		}

		last_role = 'toolResult';
	}

	return params;
}

function with_system_prompt(context: Context): Message[] {
	const prompt = context.systemPrompt ?? '';

	if (prompt.length === 0) return context.messages;

	return [
		{ role: 'system', content: prompt, timestamp: 0 },
		...context.messages,
	];
}

function system_text(content: string | TextContent[]): string {
	if (!Array.isArray(content)) return content;

	return content
		.filter((block): block is TextContent => block.type === 'text')
		.map((block) => block.text)
		.join('\n\n');
}

/** `undefined` means the turn has nothing sendable left. */
function user_content(
	content: UserMessage['content'],
): string | WireObject[] | undefined {
	if (!Array.isArray(content))
		return content.length > 0
			? sanitize_surrogates(content)
			: undefined;

	const parts: WireObject[] = [];

	for (const block of content) {
		if (block.type === 'text') {
			if (block.text.length === 0) continue;
			parts.push({
				type: 'text',
				text: sanitize_surrogates(block.text),
			});
			continue;
		}

		parts.push(image_part(block));
	}

	return parts.length > 0 ? parts : undefined;
}

function image_part(image: {
	data: string;
	mimeType: string;
}): WireObject {
	return {
		type: 'image_url',
		image_url: { url: `data:${image.mimeType};base64,${image.data}` },
	};
}

/** Image parts of a tool result, in order. */
function image_parts(
	content: ToolResultMessage['content'],
): WireObject[] {
	const parts: WireObject[] = [];

	for (const block of content) {
		if (block.type === 'image') parts.push(image_part(block));
	}

	return parts;
}

function assistant_message(
	message: AssistantMessage,
	compat: CompatSettings,
	model: Model,
): WireObject | undefined {
	const wire: WireObject = {
		role: 'assistant',
		content:
			compat.requires_assistant_after_tool_result ||
			compat.requires_non_null_assistant_content
				? ''
				: null,
	};

	const text_parts = message.content
		.filter((block): block is TextContent => block.type === 'text')
		.filter((block) => block.text.trim().length > 0)
		.map((block) => ({
			type: 'text',
			text: sanitize_surrogates(block.text),
		}));

	const text = text_parts.map((part) => part.text).join('');

	const reasoning_blocks = message.content.filter(
		(block): block is ThinkingContent => block.type === 'thinking',
	);

	const reasoning_text = reasoning_blocks.filter(
		(block) => block.thinking.trim().length > 0,
	);

	const tool_calls = message.content.filter(
		(block): block is ToolCall => block.type === 'toolCall',
	);

	const replay = resolve_reasoning_replay(reasoning_blocks);

	if (reasoning_text.length > 0) {
		if (compat.requires_thinking_as_text) {
			// No tags: the model would copy them into its own reply.
			const thinking = reasoning_text
				.map((block) => sanitize_surrogates(block.thinking))
				.join('\n\n');

			wire.content = [
				{ type: 'text', text: thinking },
				...text_parts,
			];
		} else {
			// Chat Completions wants a plain string, not an array of text blocks:
			// some models mirror an array back as literal nesting.
			if (text.length > 0) wire.content = text;

			if (
				replay !== undefined &&
				replay.kind !== 'details' &&
				replay.field !== undefined
			) {
				const field =
					model.provider === 'opencode-go' &&
					replay.field === 'reasoning'
						? 'reasoning_content'
						: replay.field;

				wire[field] = reasoning_text
					.map((block) => block.thinking)
					.join('\n');
			}
		}
	} else if (text.length > 0) {
		wire.content = text;
	}

	if (tool_calls.length > 0) {
		wire.tool_calls = tool_calls.map((call) => ({
			id: call.id,
			type: 'function',
			function: {
				name: call.name,
				arguments: JSON.stringify(call.arguments),
			},
		}));
	}

	if (replay !== undefined && replay.kind === 'details')
		wire.reasoning_details = replay.details;

	if (
		compat.requires_reasoning_content_on_assistant_messages &&
		model.reasoning &&
		wire.reasoning_content === undefined
	) {
		wire.reasoning_content = '';
	}

	const content = wire.content;

	const has_content = is_string(content)
		? content.length > 0
		: Array.isArray(content) && content.length > 0;

	// A turn with neither content nor calls (an aborted response) is not replayable.
	if (!has_content && wire.tool_calls === undefined) return undefined;

	return wire;
}

type ReasoningReplay =
	| { kind: 'field'; field: string }
	| { kind: 'details'; details: unknown[] };

function resolve_reasoning_replay(
	blocks: ThinkingContent[],
): ReasoningReplay | undefined {
	const signatures = blocks.map((block) =>
		decode_thinking_signature(block.thinkingSignature),
	);

	const details = signatures.find(
		(signature) => signature?.kind === 'details',
	);

	if (details !== undefined) return details;

	const first_with_text = blocks.findIndex(
		(block) => block.thinking.trim().length > 0,
	);

	if (first_with_text === -1) return undefined;
	const signature = signatures[first_with_text];

	return signature?.kind === 'field' ? signature : undefined;
}

function decode_thinking_signature(
	signature: string | undefined,
): ReasoningReplay | undefined {
	if (signature === undefined || signature === '') return undefined;

	if (reasoning_fields.has(signature))
		return { kind: 'field', field: signature };

	if (!signature.startsWith('[')) return undefined;

	try {
		const value: unknown = JSON.parse(signature);

		if (
			Array.isArray(value) &&
			value.length > 0 &&
			value.every(is_reasoning_detail)
		) {
			return { kind: 'details', details: value };
		}
	} catch {
		return undefined;
	}

	return undefined;
}

interface ReasoningDetail extends WireObject {
	type:
		| 'reasoning.summary'
		| 'reasoning.encrypted'
		| 'reasoning.text';
}

function is_reasoning_detail(
	value: unknown,
): value is ReasoningDetail {
	if (!is_object(value)) return false;

	if (!valid_common_detail(value)) return false;

	switch (value.type) {
		case 'reasoning.summary':
			return is_string(value.summary);
		case 'reasoning.encrypted':
			return is_string(value.data);
		case 'reasoning.text':
			return (
				is_string(value.text) &&
				(value.signature == null || is_string(value.signature))
			);
		default:
			return false;
	}
}

function valid_common_detail(value: WireObject): boolean {
	return (
		(value.id == null || is_string(value.id)) &&
		(value.format == null || is_string(value.format)) &&
		(value.index == null || is_number(value.index))
	);
}

/** A `reasoning.text` delta that carries only a signature still opens/extends the entry. */
function is_signature_only_detail(
	value: unknown,
): value is ReasoningDetail {
	if (!is_object(value) || !valid_common_detail(value)) return false;

	if (value.type !== 'reasoning.text') return false;

	if (value.text != null) return false;

	return is_string(value.signature) && value.signature !== '';
}

/** Merge streamed deltas of one reasoning entry; distinct indices stay separate. */
function append_reasoning_detail(
	details: ReasoningDetail[],
	detail: ReasoningDetail,
): void {
	const last = details[details.length - 1];

	const same_index =
		last !== undefined &&
		(detail.index === undefined ||
			last.index === undefined ||
			detail.index === last.index);

	if (
		same_index &&
		last.type === 'reasoning.text' &&
		detail.type === 'reasoning.text'
	) {
		last.text = String(last.text) + detail.text;

		if (is_string(detail.signature) && last.signature === undefined)
			last.signature = detail.signature;
		fill_detail_fields(last, detail);

		return;
	}

	if (
		same_index &&
		last.type === 'reasoning.summary' &&
		detail.type === 'reasoning.summary'
	) {
		last.summary = String(last.summary) + detail.summary;
		fill_detail_fields(last, detail);

		return;
	}

	details.push({ ...detail });
}

function fill_detail_fields(
	target: ReasoningDetail,
	source: ReasoningDetail,
): void {
	if (target.id === undefined) target.id = source.id;

	if (target.format === undefined) target.format = source.format;

	if (target.index === undefined) target.index = source.index;
}

/**
 * Replay-side normalisation: drop another model's thinking, strip replay data
 * that only its own model can use, and answer orphaned/aborted tool rounds so
 * the transcript is one every host accepts.
 */
function transform_messages(
	messages: Message[],
	model: Model,
): Message[] {
	const normalized_ids = new Map<string, string>();
	const image_supported = model.input.includes('image');

	const normalized = messages.map(with_content);

	const downgraded = normalized.map((message) => {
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

	const transformed = downgraded.map((message) => {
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
				// Another model's thinking is not valid replay data and reads as part of the reply.
				if (!same_model) continue;

				if (
					block.redacted === true ||
					block.thinkingSignature !== undefined
				) {
					content.push(block);
					continue;
				}

				if (block.thinking.trim().length === 0) continue;
				content.push(block);
				continue;
			}

			if (block.type === 'toolCall') {
				if (same_model) {
					content.push(block);
					continue;
				}

				const id = normalize_tool_call_id(block.id, model);

				if (id !== block.id) normalized_ids.set(block.id, id);

				const call: ToolCall = {
					type: 'toolCall',
					id,
					name: block.name,
					arguments: block.arguments,
				};

				if (block.argumentsError !== undefined)
					call.argumentsError = block.argumentsError;

				if (block.namespace !== undefined)
					call.namespace = block.namespace;

				content.push(call);
				continue;
			}

			content.push(block);
		}

		return { ...message, content };
	});

	// Second pass: start tool rounds cleanly and answer calls that never got a result.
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

	for (const message of transformed) {
		if (message.role === 'assistant') {
			close_pending_calls();

			// An errored or aborted turn is incomplete: it may hold partial reasoning or calls.
			if (
				message.stopReason === 'error' ||
				message.stopReason === 'aborted'
			)
				continue;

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

/** One block of user or tool-result content as the transcript carries it. */
type ContentBlock = TextContent | ImageContent;

/**
 * A message stored by an older session may carry no content at all; an absent
 * or null content becomes an empty block list so the passes below are total.
 */
function with_content(message: Message): Message {
	const content: unknown = message.content;

	if (content !== null && content !== undefined) return message;

	return { ...message, content: [] };
}

/** Replace image blocks with one placeholder each, collapsing runs of them. */
function replace_images(
	content: ContentBlock[],
	placeholder: string,
): ContentBlock[] {
	const replaced: ContentBlock[] = [];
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

function normalize_tool_call_id(id: string, model: Model): string {
	// Responses-API ids arrive as `{call_id}|{item_id}`; Chat Completions wants
	// one distinct, sanitized id per call.
	if (id.includes('|')) {
		const separator = id.indexOf('|');

		const call_id = id
			.slice(0, separator)
			.replace(/[^a-zA-Z0-9_-]/g, '_');

		const item_id = id
			.slice(separator + 1)
			.replace(/[^a-zA-Z0-9_-]/g, '_');

		const combined =
			item_id.length > 0 ? `${call_id}_${item_id}` : call_id;

		if (combined.length <= max_tool_call_id_length) return combined;
		const hash = short_hash(id).slice(0, 8);

		const prefix = call_id.slice(
			0,
			Math.max(1, max_tool_call_id_length - hash.length - 1),
		);

		return `${prefix}_${hash}`;
	}

	if (
		model.provider === 'openai' &&
		id.length > max_tool_call_id_length
	)
		return id.slice(0, max_tool_call_id_length);

	return id;
}

function short_hash(value: string): string {
	let hash = 0x811c9dc5;

	for (let index = 0; index < value.length; index++) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}

	return hash.toString(16).padStart(8, '0');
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

// ---------------------------------------------------------------------------
// Stream
// ---------------------------------------------------------------------------

interface StreamState {
	model: Model;
	compat: CompatSettings;
	reply: AssistantMessage;
	emit: Emit;
	signal: AbortSignal | undefined;
	text_block: TextContent | undefined;
	thinking_block: ThinkingContent | undefined;
	reasoning_details: ReasoningDetail[] | undefined;
	calls_by_index: Map<number, ToolCall>;
	calls_by_id: Map<string, ToolCall>;
	call_text: Map<ToolCall, string>;
	has_finish_reason: boolean;
	saw_done: boolean;
}

export async function completions(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	const compat = resolve_compat(model);
	const api_key = resolve_api_key(model, options);
	const retention = resolve_cache_retention(options);

	const session_id =
		retention === 'none' ? undefined : options.sessionId;

	const headers = request_headers(
		model,
		options,
		api_key,
		compat,
		session_id,
	);

	const body = build_body(
		model,
		context,
		options,
		compat,
		retention,
		session_id,
	);

	const reply = reply_for(model);

	const response = await post_json(
		chat_completions_url(
			model.provider === 'azure'
				? azure_base_url(model, options)
				: model.baseUrl,
		),
		body,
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
		text_block: undefined,
		thinking_block: undefined,
		reasoning_details: undefined,
		calls_by_index: new Map(),
		calls_by_id: new Map(),
		call_text: new Map(),
		has_finish_reason: false,
		saw_done: false,
	};

	for await (const frame of sse(response, options.signal))
		handle_event(state, frame.data);

	return finish_stream(state);
}

function handle_event(state: StreamState, data: string): void {
	const raw = data.trim();

	if (raw === '') return;

	if (raw === '[DONE]') {
		state.saw_done = true;

		return;
	}

	let payload: unknown;

	try {
		payload = JSON.parse(raw);
	} catch {
		throw new Error(
			`Malformed Chat Completions stream event: ${raw.slice(0, 120)}`,
		);
	}

	if (!is_object(payload))
		throw new Error(
			`Malformed Chat Completions stream event: ${raw.slice(0, 120)}`,
		);

	const error = error_from_payload(payload);

	if (error !== undefined) throw error;

	// Every chunk of one streamed completion repeats the same id.
	const response_id = text_of(payload.id);

	if (
		state.reply.responseId === undefined &&
		response_id !== undefined
	) {
		state.reply.responseId = response_id;
	}

	const response_model = text_of(payload.model);

	if (
		response_model !== undefined &&
		response_model !== state.model.id &&
		state.reply.responseModel === undefined
	) {
		state.reply.responseModel = response_model;
	}

	const usage = payload.usage;

	if (is_object(usage)) read_usage(state, usage);

	const choices = payload.choices;

	const choice =
		Array.isArray(choices) && is_object(choices[0])
			? choices[0]
			: undefined;

	if (choice === undefined) return;

	// Some hosts (Moonshot) put usage on the choice instead of the chunk.
	if (!is_object(usage) && is_object(choice.usage))
		read_usage(state, choice.usage);

	const finish_reason = text_of(choice.finish_reason);

	if (finish_reason !== undefined) {
		state.reply.rawStopReason = finish_reason;
		const mapped = map_finish_reason(finish_reason);

		if (mapped.error !== undefined) {
			state.reply.stopReason = 'error';
			state.reply.errorMessage = mapped.error;
		} else if (mapped.stop !== undefined) {
			state.reply.stopReason = mapped.stop;
		}

		state.has_finish_reason = true;
	}

	const delta = choice.delta;

	if (is_object(delta)) apply_delta(state, delta);
}

function apply_delta(state: StreamState, delta: WireObject): void {
	// Reasoning before content: proxies such as LiteLLM put both in one delta,
	// and the thinking block must come first. The first non-empty field wins
	// because some hosts echo the same text in two of them.
	let reasoning_field: string | undefined;
	let reasoning_text = '';

	for (const field of reasoning_content_fields) {
		const value = text_of(delta[field]);

		if (value !== undefined) {
			reasoning_field = field;
			reasoning_text = value;
			break;
		}
	}

	if (reasoning_field !== undefined)
		push_thinking(state, reasoning_field, reasoning_text);

	const details = delta.reasoning_details;

	if (Array.isArray(details)) {
		for (const value of details) {
			let detail: ReasoningDetail | undefined;

			if (is_reasoning_detail(value)) detail = value;
			else if (is_signature_only_detail(value))
				detail = { ...value, type: 'reasoning.text', text: '' };

			if (detail === undefined) continue;

			ensure_thinking_block(state, '');
			state.reasoning_details ??= [];
			append_reasoning_detail(state.reasoning_details, detail);
		}
	}

	const content = text_of(delta.content);

	if (content !== undefined) push_text(state, content);

	const tool_calls = delta.tool_calls;

	if (Array.isArray(tool_calls)) {
		for (const tool_call of tool_calls) {
			if (is_object(tool_call)) apply_tool_call(state, tool_call);
		}
	}
}

function push_text(state: StreamState, delta: string): void {
	const block = ensure_text_block(state);
	block.text += delta;
	state.emit({
		type: 'text_delta',
		contentIndex: content_index(state, block),
		delta,
		partial: state.reply,
	});
}

function ensure_text_block(state: StreamState): TextContent {
	if (state.text_block === undefined) {
		const block: TextContent = { type: 'text', text: '' };
		state.reply.content.push(block);
		state.text_block = block;
		state.emit({
			type: 'text_start',
			contentIndex: content_index(state, block),
			partial: state.reply,
		});
	}

	return state.text_block;
}

function push_thinking(
	state: StreamState,
	field: string,
	delta: string,
): void {
	const block = ensure_thinking_block(state, field);
	block.thinking += delta;
	state.emit({
		type: 'thinking_delta',
		contentIndex: content_index(state, block),
		delta,
		partial: state.reply,
	});
}

function ensure_thinking_block(
	state: StreamState,
	signature: string,
): ThinkingContent {
	if (state.thinking_block === undefined) {
		const block: ThinkingContent = { type: 'thinking', thinking: '' };

		if (signature !== '') block.thinkingSignature = signature;

		state.reply.content.push(block);
		state.thinking_block = block;
		state.emit({
			type: 'thinking_start',
			contentIndex: content_index(state, block),
			partial: state.reply,
		});
	}

	return state.thinking_block;
}

function apply_tool_call(
	state: StreamState,
	value: WireObject,
): void {
	const index = number_of(value.index);

	const stream_index =
		index !== undefined && Number.isInteger(index)
			? index
			: undefined;

	const body = is_object(value.function) ? value.function : undefined;
	const id = is_string(value.id) ? value.id : '';
	const name = text_of(body?.name) ?? '';

	let block =
		stream_index === undefined
			? undefined
			: state.calls_by_index.get(stream_index);

	if (block === undefined && id !== '')
		block = state.calls_by_id.get(id);

	if (block === undefined) {
		block = { type: 'toolCall', id, name, arguments: {} };
		state.reply.content.push(block);
		state.call_text.set(block, '');
		state.emit({
			type: 'toolcall_start',
			contentIndex: content_index(state, block),
			partial: state.reply,
		});
	}

	if (
		stream_index !== undefined &&
		!state.calls_by_index.has(stream_index)
	)
		state.calls_by_index.set(stream_index, block);

	if (id !== '') {
		if (block.id === '') block.id = id;
		state.calls_by_id.set(id, block);
	}

	if (block.name === '' && name !== '') block.name = name;

	const fragment = is_string(body?.arguments) ? body.arguments : '';

	if (fragment === '') return;

	const text = (state.call_text.get(block) ?? '') + fragment;
	state.call_text.set(block, text);

	const partial = partial_arguments(text);

	if (partial !== undefined) block.arguments = partial;

	state.emit({
		type: 'toolcall_delta',
		contentIndex: content_index(state, block),
		delta: fragment,
		partial: state.reply,
	});
}

function content_index(
	state: StreamState,
	block: TextContent | ThinkingContent | ToolCall,
): number {
	return state.reply.content.indexOf(block);
}

function read_usage(state: StreamState, raw: WireObject): void {
	const prompt_tokens = number_of(raw.prompt_tokens) ?? 0;

	// `cached_tokens` is cache-read; hosts place it in prompt_tokens_details,
	// a top-level prompt_cache_hit_tokens (DeepSeek) or cached_tokens (Kimi).
	const cache_read =
		nested_number(raw, 'prompt_tokens_details', 'cached_tokens') ??
		number_of(raw.prompt_cache_hit_tokens) ??
		number_of(raw.cached_tokens) ??
		0;

	const cache_write =
		nested_number(
			raw,
			'prompt_tokens_details',
			'cache_write_tokens',
		) ?? 0;

	const output = number_of(raw.completion_tokens) ?? 0;
	// OpenAI completion_tokens already includes reasoning tokens.
	const input = Math.max(0, prompt_tokens - cache_read - cache_write);

	set_usage(state.reply, state.model, {
		input,
		output,
		cacheRead: cache_read,
		cacheWrite: cache_write,
	});

	const reasoning =
		nested_number(
			raw,
			'completion_tokens_details',
			'reasoning_tokens',
		) ?? number_of(raw.reasoning_tokens);

	if (reasoning !== undefined)
		state.reply.usage.reasoning = reasoning;
}

function finish_stream(state: StreamState): AssistantMessage {
	for (const block of state.reply.content) finish_block(state, block);

	const signal = state.signal;

	if (signal !== undefined && signal.aborted)
		throw abort_error(signal);

	if (
		!state.has_finish_reason &&
		!state.compat.supports_finish_reason
	) {
		const has_calls = state.reply.content.some(
			(block) => block.type === 'toolCall',
		);

		state.reply.stopReason = has_calls ? 'toolUse' : 'stop';
	}

	if (state.has_finish_reason && state.reply.stopReason === 'error') {
		throw new Error(
			state.reply.errorMessage ??
				'Provider returned an error stop reason',
		);
	}

	if (state.compat.supports_finish_reason && !state.has_finish_reason)
		throw new Error('Stream ended without finish_reason');

	return state.reply;
}

function finish_block(
	state: StreamState,
	block: TextContent | ThinkingContent | ToolCall,
): void {
	const index = state.reply.content.indexOf(block);

	if (index === -1) return;

	if (block.type === 'text') {
		state.emit({
			type: 'text_end',
			contentIndex: index,
			content: block.text,
			partial: state.reply,
		});

		return;
	}

	if (block.type === 'thinking') {
		apply_reasoning_signature(state, block);
		state.emit({
			type: 'thinking_end',
			contentIndex: index,
			content: block.thinking,
			partial: state.reply,
		});

		return;
	}

	const text = state.call_text.get(block) ?? '';
	state.call_text.delete(block);

	const parsed = parse_tool_arguments(text);
	block.arguments = parsed.arguments;

	if (parsed.error !== undefined) block.argumentsError = parsed.error;

	state.emit({
		type: 'toolcall_end',
		contentIndex: index,
		toolCall: block,
		partial: state.reply,
	});
}

/** `reasoning_details` is replay metadata, recorded once the block is final. */
function apply_reasoning_signature(
	state: StreamState,
	block: ThinkingContent,
): void {
	if (
		state.reasoning_details !== undefined &&
		state.reasoning_details.length > 0
	) {
		block.thinkingSignature = JSON.stringify(state.reasoning_details);
	}
}

interface ParsedToolArguments {
	arguments: ToolCall['arguments'];
	error?: string;
}

function parse_tool_arguments(text: string): ParsedToolArguments {
	if (text.trim() === '') return { arguments: {} };

	try {
		return { arguments: parse_args(text) };
	} catch (error) {
		const message =
			error instanceof Error ? error.message : String(error);

		return {
			arguments: {},
			error: `${message}\n\nReceived arguments:\n${text}`,
		};
	}
}

/** The longest prefix of a JSON object that closes into valid JSON; informal, for live display. */
function partial_arguments(text: string): JsonObject | undefined {
	const direct = parse_object(text);

	if (direct !== undefined) return direct;

	const closed = close_open_json(text);

	if (closed === undefined || closed === text) return undefined;

	return parse_object(closed);
}

function parse_object(text: string): JsonObject | undefined {
	try {
		const value: unknown = JSON.parse(text);

		// SAFETY: JSON.parse only yields JSON values, and this one is an object.
		return is_object(value) ? (value as JsonObject) : undefined;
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

interface FinishReasonMapping {
	stop?: 'stop' | 'length' | 'toolUse';
	error?: string;
}

function map_finish_reason(reason: string): FinishReasonMapping {
	switch (reason) {
		case 'stop':
		case 'end':
			return { stop: 'stop' };
		case 'length':
			return { stop: 'length' };
		case 'function_call':
		case 'tool_calls':
			return { stop: 'toolUse' };
		case 'content_filter':
			return { error: 'Provider finish_reason: content_filter' };
		case 'network_error':
			return { error: 'Provider finish_reason: network_error' };
		default:
			return { error: `Provider finish_reason: ${reason}` };
	}
}

function error_from_payload(payload: WireObject): Error | undefined {
	const candidate =
		payload.error ?? (payload.type === 'error' ? payload : undefined);

	if (candidate === undefined || candidate === null) return undefined;

	let message = 'Provider error';

	const candidate_text = text_of(candidate);

	if (candidate_text !== undefined) {
		message = candidate_text;
	} else if (is_object(candidate)) {
		const detail =
			text_of(candidate.message) ?? text_of(payload.message);

		if (detail !== undefined) message = detail;
	}

	const status = [
		is_object(candidate) ? candidate.status : undefined,
		is_object(candidate) ? candidate.code : undefined,
		payload.status,
	]
		.map(number_of)
		.find((value) => value !== undefined);

	return provider_error(message, status);
}

function provider_error(
	message: string,
	status: number | undefined,
): Error {
	const error: Error & { status?: number } = new Error(message);

	if (status !== undefined) error.status = status;

	return error;
}

function abort_error(signal: AbortSignal): Error {
	if (signal.reason instanceof Error) return signal.reason;
	const error = new Error('Request was aborted');
	error.name = 'AbortError';

	return error;
}
