/**
 * Google Gemini (`google-generative-ai`) and Google Vertex AI (`google-vertex`)
 * adapters, over the REST `:streamGenerateContent` endpoint.
 *
 * Protocol facts used here: the resource path (`models/{id}` for Gemini,
 * `publishers/google/models/{id}` or a project-scoped path for Vertex), the
 * `alt=sse` query, the `x-goog-api-key` header (or `authorization: Bearer` for a
 * Google access token), the request body (`contents`, `systemInstruction`,
 * `tools`, `toolConfig`, `generationConfig`, `thinkingConfig`) and the chunk
 * shape (`candidates[].content.parts`, `usageMetadata`, `promptFeedback`).
 *
 * Behaviour follows the previous package's Google adapters where it is a
 * compatibility contract: one leading system instruction, function
 * declarations in `parametersJsonSchema`, thought signatures kept for replay,
 * `thinkingLevel` for Gemini 3+ else `thinkingBudget`, and usage read from
 * `usageMetadata`.
 */
import {
	clamp_thinking_level,
	normalize_context,
} from './helpers.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	JsonObject,
	JsonValue,
	Model,
	ModelThinkingLevel,
	SimpleStreamOptions,
	StopReason,
	TextContent,
	ThinkingBudgets,
	ThinkingContent,
	Tool,
	ToolCall,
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
import { post_json, reply_for, set_usage, sse } from './wire.ts';

/** Gemini's per-tool-call id limit, applied when replaying to models that need ids. */
const max_tool_call_id_length = 64;

/** Levels Gemini accepts in `thinkingConfig.thinkingLevel`. */
const google_levels = [
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
] as const;

type GoogleLevel = (typeof google_levels)[number];

/** The wire spelling of each level. */
const level_wire: Record<GoogleLevel, string> = {
	minimal: 'MINIMAL',
	low: 'LOW',
	medium: 'MEDIUM',
	high: 'HIGH',
	xhigh: 'XHIGH',
};

/** Default `thinkingBudget` per 2.5 model family, as the provider documents. */
const default_budgets: readonly {
	match: string;
	budgets: Record<'minimal' | 'low' | 'medium' | 'high', number>;
}[] = [
	{
		match: '2.5-pro',
		budgets: { minimal: 128, low: 2048, medium: 8192, high: 32768 },
	},
	{
		match: '2.5-flash-lite',
		budgets: { minimal: 512, low: 2048, medium: 8192, high: 24576 },
	},
	{
		match: '2.5-flash',
		budgets: { minimal: 128, low: 2048, medium: 8192, high: 24576 },
	},
];

/** Finish reasons that end the turn. Every other reason is a provider refusal. */
const length_finish_reasons = new Set(['MAX_TOKENS', 'CONTINUATION']);

/** Schema keywords whose values are name -> subschema maps, not keywords. */
const name_map_keywords = new Set([
	'properties',
	'patternProperties',
	'$defs',
	'definitions',
	'dependentSchemas',
	'dependencies',
]);

/** Schema keywords holding a subschema or a list of them. */
const subschema_keywords = new Set([
	'additionalProperties',
	'unevaluatedProperties',
	'propertyNames',
	'items',
	'prefixItems',
	'additionalItems',
	'unevaluatedItems',
	'contains',
	'allOf',
	'anyOf',
	'oneOf',
	'not',
	'if',
	'then',
	'else',
	'contentSchema',
]);

/** The schema document a tool declares, as the wire reader sees it. */
function tool_schema(tool: Tool): JsonValue {
	const parameters: JsonValue = tool.parameters;

	return is_object(parameters) ? parameters : {};
}

/** A non-negative count, treating a missing or nonsensical value as zero. */
function count_of<T>(value: T): number {
	const count = number_of(value);

	return count !== undefined && count > 0 ? count : 0;
}

/** Replace lone UTF-16 surrogates, which providers reject in a JSON body. */
function sanitize_surrogates(text: string): string {
	let result = '';

	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);

		if (code >= 0xd800 && code <= 0xdbff) {
			const next = text.charCodeAt(index + 1);

			if (next >= 0xdc00 && next <= 0xdfff) {
				result += text[index] + text[index + 1];
				index++;
				continue;
			}

			result += '\uFFFD';
			continue;
		}

		if (code >= 0xdc00 && code <= 0xdfff) {
			result += '\uFFFD';
			continue;
		}

		result += text[index];
	}

	return result;
}

// ---------------------------------------------------------------------------
// Credentials, hosts and endpoints
// ---------------------------------------------------------------------------

/**
 * `api-key` sends `x-goog-api-key`; `access-token` sends
 * `authorization: Bearer` and the project-scoped Vertex path.
 */
type VertexAuthMode = 'api-key' | 'access-token';

/**
 * The caller's key, or an empty string when the caller supplies its own
 * `authorization` header.
 */
function resolve_api_key(
	model: Model,
	options: SimpleStreamOptions,
): string {
	if (options.apiKey !== undefined && options.apiKey !== '')
		return options.apiKey;

	for (const [name, value] of Object.entries(options.headers ?? {})) {
		if (
			name.toLowerCase() === 'authorization' &&
			value !== null &&
			value.trim() !== ''
		)
			return '';
	}

	throw new Error(`No API key for provider: ${model.provider}`);
}

/**
 * How a Vertex credential is sent. A Google OAuth access token always starts
 * with `ya29.`; `compat.vertexAuth` names the mode when a key or proxy token
 * cannot be told apart by its prefix, which is also what a custom base needs.
 */
function vertex_auth_mode(
	model: Model,
	options: SimpleStreamOptions,
	api_key: string,
): VertexAuthMode {
	const declared = model.compat?.['vertexAuth'];

	if (declared !== undefined && declared !== null) {
		if (declared === 'api-key' || declared === 'access-token')
			return declared;

		const named = is_string(declared)
			? declared
			: JSON.stringify(declared);

		throw new Error(
			`Unsupported Google Vertex auth mode for ${model.provider}/${model.id}: ${named}`,
		);
	}

	if (api_key === '') return 'access-token';

	return api_key.startsWith('ya29.') ? 'access-token' : 'api-key';
}

function env_value(
	name: string,
	env: Record<string, string> | undefined,
): string | undefined {
	const scoped = env?.[name];

	if (scoped !== undefined && scoped !== '') return scoped;

	const ambient = process.env[name];

	return ambient !== undefined && ambient !== ''
		? ambient
		: undefined;
}

/** Whether a base URL already names an API version, so one is not appended. */
function has_api_version(base_url: string): boolean {
	const version = /(?:^|\/)v\d+(?:beta\d*)?(?:\/|$)/;

	try {
		return new URL(base_url).pathname
			.split('/')
			.some((part) => /^v\d+(?:beta\d*)?$/.test(part));
	} catch {
		return version.test(base_url);
	}
}

function base_with_version(
	base_url: string,
	version: string,
): string {
	const trimmed = base_url.trim().replace(/\/+$/, '');

	if (trimmed === '')
		throw new Error(
			'A Google model needs a base URL, such as https://generativelanguage.googleapis.com/v1beta.',
		);

	return has_api_version(trimmed) ? trimmed : `${trimmed}/${version}`;
}

/**
 * The Vertex host with `{location}` and `{project}` filled in. `global` and a
 * missing location both mean the location-less host, which serves the
 * express-mode (API key) path.
 */
function vertex_base(
	base_url: string,
	project: string | undefined,
	location: string | undefined,
): string {
	let base = base_url.trim() || 'https://aiplatform.googleapis.com';

	if (base.includes('{location}')) {
		const host_location =
			location !== undefined && location !== 'global'
				? location
				: undefined;

		base =
			host_location === undefined
				? base.replace('{location}-', '').replace('{location}', '')
				: base.replaceAll('{location}', host_location);
	}

	if (base.includes('{project}'))
		base = base.replaceAll('{project}', project ?? '');

	return base;
}

function gemini_url(model: Model): string {
	const base = base_with_version(model.baseUrl, 'v1beta');

	return `${base}/models/${encodeURIComponent(model.id)}:streamGenerateContent?alt=sse`;
}

function vertex_url(
	model: Model,
	options: SimpleStreamOptions,
	mode: VertexAuthMode,
): string {
	const project =
		env_value('GOOGLE_CLOUD_PROJECT', options.env) ??
		env_value('GCLOUD_PROJECT', options.env);

	const location = env_value('GOOGLE_CLOUD_LOCATION', options.env);
	const base = vertex_base(model.baseUrl, project, location);
	const resource = `${encodeURIComponent(model.id)}:streamGenerateContent?alt=sse`;

	if (mode === 'access-token') {
		if (project === undefined)
			throw new Error(
				'Google Vertex AI needs a project id: pass env.GOOGLE_CLOUD_PROJECT or set GOOGLE_CLOUD_PROJECT/GCLOUD_PROJECT.',
			);

		return `${base_with_version(base, 'v1')}/projects/${project}/locations/${location ?? 'global'}/publishers/google/models/${resource}`;
	}

	return `${base_with_version(base, 'v1')}/publishers/google/models/${resource}`;
}

function request_headers(
	model: Model,
	mode: VertexAuthMode,
	api_key: string,
) {
	const headers: Record<string, string> = {};

	headers.accept = 'text/event-stream';

	if (model.api === 'google-vertex' && mode === 'access-token') {
		if (api_key !== '') headers.authorization = `Bearer ${api_key}`;

		return headers;
	}

	if (api_key !== '') headers['x-goog-api-key'] = api_key;

	return headers;
}

// ---------------------------------------------------------------------------
// Thinking configuration
// ---------------------------------------------------------------------------

/** Whether a string is one of the levels Gemini accepts. */
function is_google_level(value: string): value is GoogleLevel {
	return google_levels.some((candidate) => candidate === value);
}

/** A Google thinking level for one of our levels, through the model's map. */
function resolve_google_level(
	model: Model,
	level: ModelThinkingLevel,
): GoogleLevel {
	const mapped = model.thinkingLevelMap?.[level];

	const resolved = is_string(mapped) ? mapped.toLowerCase() : level;

	if (is_google_level(resolved)) return resolved;

	throw new Error(
		`Unsupported Google thinking level mapping for ${model.provider}/${model.id}: ${level} -> ${String(mapped)}`,
	);
}

/** The major Gemini version in an id, when the id names one. */
function gemini_major(id: string): number | undefined {
	const match = id.toLowerCase().match(/gemini(?:-live)?-(\d+)/);

	return match ? Number.parseInt(match[1], 10) : undefined;
}

/**
 * Whether the model takes a discrete `thinkingLevel` instead of a token
 * `thinkingBudget`: Gemini 3 Pro/Flash, Gemini 4 and later, the latest aliases
 * and Gemma 4. This only picks the wire field; which levels a model offers
 * comes from its `thinkingLevelMap`.
 */
function uses_thinking_level(model: Model): boolean {
	const id = model.id.toLowerCase();

	return (
		/gemini-3(?:\.\d+)?-(?:pro|flash)/.test(id) ||
		(gemini_major(id) ?? 0) >= 4 ||
		id === 'gemini-flash-latest' ||
		id === 'gemini-flash-lite-latest' ||
		/gemma-?4/.test(id)
	);
}

/** `thinkingConfig` for a request that asks for no reasoning at all. */
function disabled_thinking(model: Model): WireObject {
	if (!uses_thinking_level(model)) return { thinkingBudget: 0 };

	const fallback = clamp_thinking_level(model, 'off');

	if (fallback === 'off') return { thinkingBudget: 0 };

	return {
		thinkingLevel: level_wire[resolve_google_level(model, fallback)],
	};
}

/** The documented default token budget of a 2.5 model, or `-1` (dynamic). */
function default_budget(id: string, level: GoogleLevel): number {
	const bounded = level === 'xhigh' ? 'high' : level;

	for (const family of default_budgets)
		if (id.includes(family.match)) return family.budgets[bounded];

	return -1;
}

function thinking_budget(
	model: Model,
	level: GoogleLevel,
	custom: ThinkingBudgets | undefined,
): number {
	const bounded = level === 'xhigh' ? 'high' : level;
	const override = custom?.[bounded];

	return override !== undefined
		? override
		: default_budget(model.id, level);
}

/** `thinkingConfig` for the level the caller asked for. */
function thinking_config(
	model: Model,
	options: SimpleStreamOptions,
): WireObject | undefined {
	if (!model.reasoning) return undefined;

	const requested = options.reasoning;

	if (requested === undefined) return disabled_thinking(model);

	const clamped = clamp_thinking_level(model, requested);

	if (clamped === 'off') return disabled_thinking(model);

	const level = resolve_google_level(model, clamped);

	if (uses_thinking_level(model))
		return {
			includeThoughts: true,
			thinkingLevel: level_wire[level],
		};

	return {
		includeThoughts: true,
		thinkingBudget: thinking_budget(
			model,
			level,
			options.thinkingBudgets,
		),
	};
}

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

/** A JSON value that is an object, so a schema walk can read its members. */
function is_json_object(value: JsonValue): value is JsonObject {
	return is_object(value);
}

/** Rewrite string and number `const` values to single-value `enum`s. Gemini ignores `const`. */
function rewrite_const_as_enum(
	value: JsonValue,
	is_name_map = false,
): JsonValue {
	if (Array.isArray(value))
		return value.map((entry) => rewrite_const_as_enum(entry));

	if (!is_json_object(value)) return value;

	const result: JsonObject = {};

	for (const key of Object.keys(value)) {
		const entry = value[key];

		if (is_name_map || subschema_keywords.has(key)) {
			result[key] = rewrite_const_as_enum(entry);
			continue;
		}

		result[key] = name_map_keywords.has(key)
			? rewrite_const_as_enum(entry, true)
			: entry;
	}

	if (!is_name_map && 'const' in result && !('enum' in result)) {
		const constant = result.const;

		if (is_string(constant) || is_number(constant)) {
			delete result.const;
			result.enum = [constant];
		}
	}

	return result;
}

/** Gemini 3+ enforces required parameters in validated tool-calling modes. */
function supports_strict_tools(model: Model): boolean {
	const declared = model.compat?.['supportsStrictMode'];

	if (is_boolean(declared)) return declared;

	return (gemini_major(model.id) ?? 0) >= 3;
}

/** Whether a tool asks for schema-validated sampling. */
function wants_validated_sampling(tool: Tool): boolean {
	const sampling = tool.constrainedSampling;

	return (
		sampling !== undefined &&
		sampling !== false &&
		sampling.type === 'json_schema' &&
		sampling.strict === 'require'
	);
}

/** The function-calling mode for this request, or undefined for the default. */
function function_calling_mode(
	model: Model,
	tools: readonly Tool[],
	options: SimpleStreamOptions,
): string | undefined {
	if (options.toolChoice === 'none') return 'NONE';

	if (
		supports_strict_tools(model) &&
		tools.some(wants_validated_sampling)
	)
		return 'VALIDATED';

	if (options.toolChoice === 'auto') return 'AUTO';

	return undefined;
}

function convert_tools(tools: readonly Tool[]): WireObject[] {
	return [
		{
			functionDeclarations: tools.map((tool) => ({
				name: tool.name,
				description: tool.description,
				parametersJsonSchema: rewrite_const_as_enum(
					tool_schema(tool),
				),
			})),
		},
	];
}

// ---------------------------------------------------------------------------
// Transcript conversion
// ---------------------------------------------------------------------------

/** Whether the model needs an explicit id on each function call and response. */
function requires_tool_call_id(id: string): boolean {
	const lowered = id.toLowerCase();

	return (
		lowered.startsWith('claude-') ||
		lowered.startsWith('gpt-oss-') ||
		(gemini_major(lowered) ?? 0) >= 3
	);
}

/** Gemini accepts ids of alphanumerics, `_` and `-`, up to 64 characters. */
function normalize_tool_call_id(id: string): string {
	return id
		.replace(/[^a-zA-Z0-9_-]/g, '_')
		.slice(0, max_tool_call_id_length);
}

/** Gemini 3+ takes images nested in the function response; older models do not. */
function supports_multimodal_function_response(id: string): boolean {
	const major = gemini_major(id);

	return major === undefined || major >= 3;
}

/** A base64 thought signature that can be replayed, if it is one. */
function replayable_signature(
	signature: string | undefined,
): string | undefined {
	if (signature === undefined || signature === '') return undefined;

	if (signature.length % 4 !== 0) return undefined;

	return /^[A-Za-z0-9+/_-]+={0,2}$/.test(signature)
		? signature
		: undefined;
}

/**
 * The leading system instruction: the prompt of every system message replayed
 * into one text, with named sections rendered after it in insertion order.
 */
function system_instruction_text(
	messages: Context['messages'],
): string {
	const parts: string[] = [];
	const sections = new Map<string, string>();

	for (const message of messages) {
		if (message.role !== 'system') continue;

		const text = is_string(message.content)
			? message.content
			: message.content
					.map((block) => (block.type === 'text' ? block.text : ''))
					.join('\n');

		if (text.length > 0) parts.push(text);

		for (const [name, value] of Object.entries(
			message.sections ?? {},
		)) {
			if (value === null) sections.delete(name);
			else sections.set(name, value);
		}
	}

	for (const [name, value] of sections)
		parts.push(`## ${name}\n\n${value}`);

	return parts.join('\n\n');
}

/** The tools in effect at the end of the transcript. */
function current_tools(messages: Context['messages']): Tool[] {
	const tools = new Map<string, Tool>();

	for (const message of messages) {
		if (message.role !== 'system') continue;

		for (const removed of message.toolsRemoved ?? [])
			tools.delete(removed.name);

		for (const added of message.toolsAdded ?? [])
			tools.set(added.name, added);
	}

	return [...tools.values()];
}

/** One user message as a `Content`. */
function user_content(
	content: Extract<
		Context['messages'][number],
		{ role: 'user' }
	>['content'],
): WireObject | undefined {
	const parts: WireObject[] = [];

	if (is_string(content)) {
		if (content.length > 0)
			parts.push({ text: sanitize_surrogates(content) });
	} else {
		for (const block of content) {
			if (block.type === 'text') {
				if (block.text.length > 0)
					parts.push({ text: sanitize_surrogates(block.text) });
				continue;
			}

			parts.push({
				inlineData: { mimeType: block.mimeType, data: block.data },
			});
		}
	}

	return parts.length > 0 ? { role: 'user', parts } : undefined;
}

/** One assistant message as a `Content`, keeping replayable signatures. */
function model_content(
	model: Model,
	message: Extract<
		Context['messages'][number],
		{ role: 'assistant' }
	>,
): WireObject | undefined {
	const same_provider_and_model =
		message.provider === model.provider && message.model === model.id;

	const parts: WireObject[] = [];

	for (const block of message.content) {
		if (block.type === 'text') {
			const signature = same_provider_and_model
				? replayable_signature(block.textSignature)
				: undefined;

			// An empty text part is dropped unless it carries a signature Gemini
			// requires echoed back.
			if (block.text.trim() === '' && signature === undefined)
				continue;

			const part: WireObject = {
				text: sanitize_surrogates(block.text),
			};

			if (signature !== undefined) part.thoughtSignature = signature;

			parts.push(part);
			continue;
		}

		if (block.type === 'thinking') {
			if (same_provider_and_model) {
				const signature = replayable_signature(
					block.thinkingSignature,
				);

				if (block.thinking.trim() === '' && signature === undefined)
					continue;

				const part: WireObject = {
					thought: true,
					text: sanitize_surrogates(block.thinking),
				};

				if (signature !== undefined)
					part.thoughtSignature = signature;

				parts.push(part);
				continue;
			}

			// Another provider's or model's signature is unusable; the text stays.
			if (block.thinking.trim() === '') continue;

			parts.push({ text: sanitize_surrogates(block.thinking) });
			continue;
		}

		const signature = same_provider_and_model
			? replayable_signature(block.thoughtSignature)
			: undefined;

		const function_call: WireObject = {
			name: block.name,
			args: block.arguments,
		};

		if (requires_tool_call_id(model.id))
			function_call.id = normalize_tool_call_id(block.id);

		const call: WireObject = { functionCall: function_call };

		if (signature !== undefined) call.thoughtSignature = signature;

		parts.push(call);
	}

	return parts.length > 0 ? { role: 'model', parts } : undefined;
}

/** The message list as Gemini `Content[]`; system messages are not part of it. */
function convert_messages(
	model: Model,
	messages: Context['messages'],
): WireObject[] {
	const contents: WireObject[] = [];

	for (const message of messages) {
		if (message.role === 'system') continue;

		if (message.role === 'user') {
			const content = user_content(message.content);

			if (content) contents.push(content);
			continue;
		}

		if (message.role === 'assistant') {
			const content = model_content(model, message);

			if (content) contents.push(content);
			continue;
		}

		const text = message.content
			.filter((block) => block.type === 'text')
			.map((block) => block.text)
			.join('\n');

		const reads_images = model.input.includes('image');

		const images = reads_images
			? message.content.filter((block) => block.type === 'image')
			: [];

		const sent_images = message.content.some(
			(block) => block.type === 'image',
		);

		const has_text = text.trim().length > 0;
		const has_images = images.length > 0;

		const value = has_text
			? sanitize_surrogates(text)
			: has_images
				? '(see attached image)'
				: sent_images
					? '(tool image omitted: model does not support images)'
					: '';

		const image_parts = images.map((block) => ({
			inlineData: { mimeType: block.mimeType, data: block.data },
		}));

		const nested =
			has_images && supports_multimodal_function_response(model.id);

		const function_response: WireObject = {
			name: message.toolName,
			response: message.isError
				? { error: value }
				: { output: value },
		};

		if (nested) function_response.parts = image_parts;

		if (requires_tool_call_id(model.id))
			function_response.id = normalize_tool_call_id(
				message.toolCallId,
			);

		const part: WireObject = { functionResponse: function_response };

		// Gemini takes one user turn holding every function response of a turn.
		const last = contents[contents.length - 1];
		const last_parts = last?.parts;

		if (
			last?.role === 'user' &&
			Array.isArray(last_parts) &&
			last_parts.some(
				(entry) =>
					is_object(entry) && is_object(entry.functionResponse),
			)
		) {
			last_parts.push(part);
			continue;
		}

		contents.push({ role: 'user', parts: [part] });

		if (has_images && !nested) {
			contents.push({
				role: 'user',
				parts: [{ text: 'Tool result image:' }, ...image_parts],
			});
		}
	}

	return contents;
}

// ---------------------------------------------------------------------------
// Request body
// ---------------------------------------------------------------------------

/** Sampling parameters for the level in effect, request values last. */
function sampling_params(
	model: Model,
	options: SimpleStreamOptions,
): WireObject | undefined {
	const level = options.reasoning ?? 'off';
	const by_level = model.samplingParamsByThinkingLevel?.[level];

	const merged = {
		...model.samplingParams,
		...by_level,
		...options.samplingParams,
	};

	return Object.keys(merged).length > 0 ? merged : undefined;
}

function build_body(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
): WireObject {
	const messages = normalize_context(context).messages;
	const contents = convert_messages(model, messages);
	const instruction = system_instruction_text(messages);
	const tools = current_tools(messages);

	const mode =
		tools.length > 0
			? function_calling_mode(model, tools, options)
			: undefined;

	const generation: WireObject = {};

	if (options.temperature !== undefined)
		generation.temperature = options.temperature;

	if (options.maxTokens !== undefined && options.maxTokens > 0)
		generation.maxOutputTokens = options.maxTokens;

	const thinking = thinking_config(model, options);

	if (thinking) generation.thinkingConfig = thinking;

	const sampling = sampling_params(model, options);

	if (sampling) Object.assign(generation, sampling);

	const body: WireObject = { contents };

	if (instruction.length > 0)
		body.systemInstruction = { parts: [{ text: instruction }] };

	if (tools.length > 0) body.tools = convert_tools(tools);

	if (mode !== undefined)
		body.toolConfig = { functionCallingConfig: { mode } };

	if (Object.keys(generation).length > 0)
		body.generationConfig = generation;

	return body;
}

// ---------------------------------------------------------------------------
// Stream reading
// ---------------------------------------------------------------------------

interface StreamState {
	model: Model;
	reply: AssistantMessage;
	emit: Emit;
	signal?: AbortSignal;
	/** The text or thinking block deltas currently land in. */
	open?: TextContent | ThinkingContent;
	chunks: number;
	/** Whether any candidate reported a finish reason. */
	saw_finish: boolean;
	/** Formatted prompt-feedback refusal, reported when no candidate follows. */
	prompt_block?: string;
}

/** A tool-call id counter, for function calls the provider sent without one. */
let tool_call_counter = 0;

function provider_name(model: Model): string {
	return model.api === 'google-vertex' ? 'Google Vertex' : 'Google';
}

function map_finish_reason(
	reason: string,
): Extract<StopReason, 'stop' | 'length' | 'error'> {
	if (reason === 'STOP') return 'stop';

	if (length_finish_reasons.has(reason)) return 'length';

	return 'error';
}

function format_prompt_feedback(
	model: Model,
	feedback: WireObject,
): string {
	const details = [
		`${provider_name(model)} prompt blocked: ${text_of(feedback.blockReason) ?? 'unknown reason'}`,
	];

	if (is_string(feedback.blockReasonMessage))
		details.push(feedback.blockReasonMessage);

	const ratings: string[] = [];

	if (Array.isArray(feedback.safetyRatings)) {
		for (const rating of feedback.safetyRatings) {
			if (!is_object(rating)) continue;

			const category = rating.category;

			if (!is_string(category)) continue;

			const probability = rating.probability;

			ratings.push(
				is_string(probability)
					? `${category} (${probability})`
					: category,
			);
		}
	}

	if (ratings.length > 0)
		details.push(
			`Safety rating${ratings.length === 1 ? '' : 's'}: ${ratings.join(', ')}`,
		);

	return details.join('. ');
}

function read_usage(state: StreamState, metadata: WireObject): void {
	const cached = count_of(metadata.cachedContentTokenCount);
	const prompt = count_of(metadata.promptTokenCount);
	const candidates = count_of(metadata.candidatesTokenCount);
	const thoughts = count_of(metadata.thoughtsTokenCount);

	set_usage(state.reply, state.model, {
		input: Math.max(0, prompt - cached),
		output: candidates + thoughts,
		cacheRead: cached,
		cacheWrite: 0,
	});

	if ('thoughtsTokenCount' in metadata)
		state.reply.usage.reasoning = thoughts;
}

function close_open_block(state: StreamState): void {
	const block = state.open;

	if (block === undefined) return;

	state.open = undefined;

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

	state.emit({
		type: 'thinking_end',
		contentIndex: index,
		content: block.thinking,
		partial: state.reply,
	});
}

/** Text and thought parts, which share a block type per kind and end on a switch. */
function apply_text_part(
	state: StreamState,
	text: string,
	thinking: boolean,
	signature: string | undefined,
): void {
	const kind = thinking ? 'thinking' : 'text';

	if (state.open === undefined || state.open.type !== kind) {
		close_open_block(state);

		if (thinking) {
			const block: ThinkingContent = {
				type: 'thinking',
				thinking: '',
			};

			state.reply.content.push(block);
			state.open = block;
			state.emit({
				type: 'thinking_start',
				contentIndex: state.reply.content.length - 1,
				partial: state.reply,
			});
		} else {
			const block: TextContent = { type: 'text', text: '' };

			state.reply.content.push(block);
			state.open = block;
			state.emit({
				type: 'text_start',
				contentIndex: state.reply.content.length - 1,
				partial: state.reply,
			});
		}
	}

	const index = state.reply.content.length - 1;

	if (state.open.type === 'thinking') {
		const block = state.open;

		block.thinking += text;

		// A signature can arrive on the first delta only; keep it for replay.
		if (signature !== undefined) block.thinkingSignature = signature;

		state.emit({
			type: 'thinking_delta',
			contentIndex: index,
			delta: text,
			partial: state.reply,
		});

		return;
	}

	const block = state.open;

	block.text += text;

	if (signature !== undefined) block.textSignature = signature;

	state.emit({
		type: 'text_delta',
		contentIndex: index,
		delta: text,
		partial: state.reply,
	});
}

function apply_function_call(
	state: StreamState,
	part: WireObject,
): void {
	const call = part.functionCall;

	if (!is_object(call)) return;

	close_open_block(state);

	const name = is_string(call.name) ? call.name : '';

	const provided = text_of(call.id);

	const duplicate =
		provided !== undefined &&
		state.reply.content.some(
			(block) => block.type === 'toolCall' && block.id === provided,
		);

	const id =
		provided !== undefined && !duplicate
			? provided
			: `${name}_${Date.now()}_${++tool_call_counter}`;

	const signature = text_of(part.thoughtSignature);

	const args = is_object(call.args) ? call.args : {};

	const tool_call: ToolCall = {
		type: 'toolCall',
		id,
		name,
		// SAFETY: a stream frame is parsed JSON, so `call.args` holds JSON
		// values only once it is a non-array object.
		arguments: args as JsonObject,
	};

	if (signature !== undefined) tool_call.thoughtSignature = signature;

	if (call.args !== undefined && !is_object(call.args))
		tool_call.argumentsError = `Google sent non-object function arguments: ${JSON.stringify(call.args)}`;

	state.reply.content.push(tool_call);

	const index = state.reply.content.length - 1;

	state.emit({
		type: 'toolcall_start',
		contentIndex: index,
		partial: state.reply,
	});
	state.emit({
		type: 'toolcall_delta',
		contentIndex: index,
		delta: JSON.stringify(tool_call.arguments),
		partial: state.reply,
	});
	state.emit({
		type: 'toolcall_end',
		contentIndex: index,
		toolCall: tool_call,
		partial: state.reply,
	});
}

function apply_part(state: StreamState, part: WireObject): void {
	if (is_string(part.text)) {
		apply_text_part(
			state,
			part.text,
			part.thought === true,
			is_string(part.thoughtSignature)
				? part.thoughtSignature
				: undefined,
		);
	}

	if (part.functionCall !== undefined)
		apply_function_call(state, part);
}

/** An error carrying the provider's HTTP status, when it sent one. */
interface HttpFailure extends Error {
	status?: number;
}

function error_from_chunk(payload: WireObject): Error | undefined {
	const error = payload.error;

	if (!is_object(error)) return undefined;

	const message = is_string(error.message)
		? error.message
		: 'Google request failed';

	const status = number_of(error.code) ?? number_of(payload.status);

	const failure: HttpFailure = new Error(message);

	if (status !== undefined) failure.status = status;

	return failure;
}

function handle_chunk(state: StreamState, data: string): void {
	const raw = data.trim();

	if (raw === '') return;

	let payload: unknown;

	try {
		payload = JSON.parse(raw);
	} catch {
		throw new Error(
			`Malformed Google stream event: ${raw.slice(0, 120)}`,
		);
	}

	if (!is_object(payload))
		throw new Error(
			`Malformed Google stream event: ${raw.slice(0, 120)}`,
		);

	const failure = error_from_chunk(payload);

	if (failure) throw failure;

	state.chunks++;

	const response_id = text_of(payload.responseId);

	if (
		state.reply.responseId === undefined &&
		response_id !== undefined
	)
		state.reply.responseId = response_id;

	const model_version = text_of(payload.modelVersion);

	if (
		state.reply.responseModel === undefined &&
		model_version !== undefined &&
		model_version !== state.model.id
	)
		state.reply.responseModel = model_version;

	if (
		state.prompt_block === undefined &&
		is_object(payload.promptFeedback)
	) {
		const block_reason = text_of(payload.promptFeedback.blockReason);

		if (block_reason !== undefined)
			state.prompt_block = format_prompt_feedback(
				state.model,
				payload.promptFeedback,
			);
	}

	const candidates = payload.candidates;

	const candidate =
		Array.isArray(candidates) && is_object(candidates[0])
			? candidates[0]
			: undefined;

	if (candidate !== undefined) {
		const content = candidate.content;

		if (is_object(content) && Array.isArray(content.parts)) {
			for (const part of content.parts)
				if (is_object(part)) apply_part(state, part);
		}

		const finish_reason = text_of(candidate.finishReason);

		if (finish_reason !== undefined) {
			state.saw_finish = true;
			state.reply.rawStopReason = finish_reason;
			state.reply.stopReason = map_finish_reason(finish_reason);

			if (
				state.reply.stopReason === 'stop' &&
				state.reply.content.some((block) => block.type === 'toolCall')
			)
				state.reply.stopReason = 'toolUse';
		}
	}

	if (is_object(payload.usageMetadata))
		read_usage(state, payload.usageMetadata);
}

function abort_error(signal: AbortSignal): Error {
	if (signal.reason instanceof Error) return signal.reason;

	const error = new Error('Request was aborted');
	error.name = 'AbortError';

	return error;
}

function finish_stream(state: StreamState): AssistantMessage {
	close_open_block(state);

	if (state.signal?.aborted === true) throw abort_error(state.signal);

	if (state.reply.stopReason === 'pending' || !state.saw_finish) {
		if (state.prompt_block !== undefined)
			throw new Error(state.prompt_block);

		const label = state.chunks === 1 ? 'chunk' : 'chunks';

		throw new Error(
			`${provider_name(state.model)} stream ended without a finish reason after receiving ${state.chunks} ${label}`,
		);
	}

	if (state.reply.stopReason === 'error')
		throw new Error(
			state.reply.rawStopReason === undefined
				? 'An unknown error occurred'
				: `Provider stopped with: ${state.reply.rawStopReason}`,
		);

	return state.reply;
}

/**
 * Stream one Gemini or Vertex AI reply. `make_stream` owns `start`, `done` and
 * `error`; this adapter reports content and returns the finished reply.
 */
export async function google(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	if (
		model.api !== 'google-generative-ai' &&
		model.api !== 'google-vertex'
	)
		throw new Error(`Unsupported Google api: ${model.api}`);

	const api_key = resolve_api_key(model, options);

	const mode =
		model.api === 'google-vertex'
			? vertex_auth_mode(model, options, api_key)
			: 'api-key';

	const url =
		model.api === 'google-vertex'
			? vertex_url(model, options, mode)
			: gemini_url(model);

	const body = build_body(model, context, options);
	const headers = request_headers(model, mode, api_key);

	const response = await post_json(
		url,
		body,
		headers,
		model,
		options,
	);

	const state: StreamState = {
		model,
		reply: reply_for(model),
		emit,
		signal: options.signal,
		chunks: 0,
		saw_finish: false,
	};

	for await (const frame of sse(response, options.signal))
		handle_chunk(state, frame.data);

	return finish_stream(state);
}
