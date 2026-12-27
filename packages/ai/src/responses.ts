/**
 * OpenAI Responses adapter for `openai-responses`, `azure-openai-responses` and
 * `openai-codex-responses`.
 *
 * One request builder and one SSE reader serve the three routes. They differ in
 * endpoint, credential header and a few request fields, each marked where it
 * applies: Azure carries `api-key` plus `api-version` and names the deployment
 * in `model`; Codex carries the ChatGPT bearer token, its account id and the
 * `responses=experimental` beta flag, and always streams stateless with
 * `text.verbosity`.
 *
 * Requests are stateless (`store: false`), so a session continues from what the
 * transcript itself carries: a reasoning item goes back verbatim from
 * `thinkingSignature`, a message id from `textSignature`, and a tool call is
 * replayed as `call_id|item_id` plus `status: "completed"`. `make_stream` owns
 * `start`/`done`/`error`.
 */
import * as v from 'valibot';

import {
	clamp_thinking_level,
	content_text,
	normalize_context,
	openai_tool_schema,
} from './helpers.ts';
import {
	error_kind,
	ProviderResponseError,
} from './provider-error.ts';
import type {
	AssistantMessage,
	Context,
	Emit,
	ImageContent,
	JsonObject,
	Message,
	Model,
	SimpleStreamOptions,
	SystemMessage,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
	ToolResultMessage,
	Usage,
	UserMessage,
} from './types.ts';
import {
	is_boolean,
	is_object,
	is_string,
	number_of,
	text_of,
	wire_object,
	type WireObject,
} from './wire-values.ts';
import { post_json, reply_for, set_usage, sse } from './wire.ts';

// ---------------------------------------------------------------------------
// Facts
// ---------------------------------------------------------------------------

/**
 * The Responses API rejects `max_output_tokens` below 16 (earendil-works/pi#6265),
 * so a smaller request limit is raised to keep the call valid.
 */
const minimum_output_tokens = 16;
const max_id_length = 64;
const max_prompt_cache_key_length = 64;
const codex_default_base_url = 'https://chatgpt.com/backend-api';
const codex_verbosity = 'low';
const codex_beta_header = 'responses=experimental';
const codex_originator = 'svarness';
const codex_account_claim = 'https://api.openai.com/auth';
const azure_default_api_version = 'v1';

import { azure_base_url, azure_deployment } from './azure.ts';

const encrypted_reasoning = 'reasoning.encrypted_content';

const user_image_placeholder =
	'(image omitted: model does not support images)';

const tool_image_only_placeholder = '(see attached image)';
const no_tool_output = '(no tool output)';

/** A finite number member of a wire object. */
function number_at(
	source: WireObject,
	key: string,
): number | undefined {
	return number_of(source[key]);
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
	fallback: string,
): string {
	return text_of(source[key]) ?? fallback;
}

function abort_error(signal: AbortSignal): Error {
	if (signal.reason instanceof Error) return signal.reason;
	const error = new Error('Request was aborted');
	error.name = 'AbortError';

	return error;
}

// ---------------------------------------------------------------------------
// Compatibility and cache defaults
// ---------------------------------------------------------------------------

interface ResponsesCompat {
	supports_developer_role: boolean;
	supports_strict_mode: boolean;
	supports_max_output_tokens: boolean;
	supports_long_cache_retention: boolean;
	supports_explicit_prompt_cache: boolean;
	supports_additional_tools: boolean;
	inline_tools: boolean;
	prompt_cache_key_mode: string;
	session_affinity_format: string;
}

/**
 * Defaults per route, overridden by the `model.compat` keys the catalog sets.
 * Only the plain OpenAI route is strict-mode opt-in; Azure and Codex accept it
 * by default.
 */
function compat_for(model: Model): ResponsesCompat {
	const compat: WireObject = model.compat ?? {};
	const host = model.baseUrl.toLowerCase();

	return {
		supports_developer_role: boolean_override(
			compat,
			'supportsDeveloperRole',
			true,
		),
		supports_strict_mode: boolean_override(
			compat,
			'supportsStrictMode',
			model.api !== 'openai-responses',
		),
		supports_max_output_tokens: boolean_override(
			compat,
			'supportsMaxOutputTokens',
			true,
		),
		supports_long_cache_retention: boolean_override(
			compat,
			'supportsLongCacheRetention',
			true,
		),
		supports_explicit_prompt_cache: boolean_override(
			compat,
			'supportsExplicitPromptCacheMode',
			false,
		),
		inline_tools:
			compat.supportsAdditionalTools === true &&
			compat.supportsMidConvoSystemMessages === true,
		supports_additional_tools: boolean_override(
			compat,
			'supportsAdditionalTools',
			false,
		),
		prompt_cache_key_mode: string_override(
			compat,
			'promptCacheKeyMode',
			'auto',
		),
		session_affinity_format: string_override(
			compat,
			'sessionAffinityFormat',
			host.includes('openrouter.ai') ? 'openrouter' : 'openai',
		),
	};
}

/** Prompt cache retention, with the environment override the other adapters read. */
function cache_retention(
	options: SimpleStreamOptions,
): 'none' | 'short' | 'long' {
	if (options.cacheRetention !== undefined)
		return options.cacheRetention;

	return options.env?.PI_CACHE_RETENTION === 'long'
		? 'long'
		: 'short';
}

function clamp_cache_key(key: string): string {
	const characters = Array.from(key);

	return characters.length <= max_prompt_cache_key_length
		? key
		: characters.slice(0, max_prompt_cache_key_length).join('');
}

/**
 * The cache fields for one request. A session id becomes `prompt_cache_key`
 * unless the route disables it; the longer retention is a request field on the
 * OpenAI and Azure routes, and an explicit-mode option where the host takes one.
 */
function cache_fields(
	model: Model,
	options: SimpleStreamOptions,
	compat: ResponsesCompat,
): WireObject {
	const retention = cache_retention(options);

	const session_id =
		retention === 'none' ? undefined : options.sessionId;

	const fields: WireObject = {};

	if (
		session_id !== undefined &&
		compat.prompt_cache_key_mode !== 'disabled'
	)
		fields.prompt_cache_key = clamp_cache_key(session_id);

	if (model.api === 'openai-codex-responses') return fields;

	if (compat.supports_explicit_prompt_cache) {
		if (retention === 'none')
			fields.prompt_cache_options = { mode: 'explicit' };
		else if (
			retention === 'long' &&
			compat.supports_long_cache_retention
		)
			fields.prompt_cache_options = { ttl: '30m' };

		return fields;
	}

	if (retention === 'long' && compat.supports_long_cache_retention)
		fields.prompt_cache_retention = '24h';

	return fields;
}

// ---------------------------------------------------------------------------
// Endpoint and credentials
// ---------------------------------------------------------------------------

/** `base/responses`, unless the configured base already names the endpoint. */
function responses_url(base_url: string): string {
	const base = base_url.trim().replace(/\/+$/, '');

	if (base === '')
		throw new Error('The Responses API needs a base URL');

	if (base.endsWith('/responses')) return base;

	return `${base}/responses`;
}

function codex_url(base_url: string): string {
	const trimmed = base_url.trim();

	const base = (
		trimmed === '' ? codex_default_base_url : trimmed
	).replace(/\/+$/, '');

	if (base.endsWith('/codex/responses')) return base;

	if (base.endsWith('/codex')) return `${base}/responses`;

	return `${base}/codex/responses`;
}

function azure_url(
	model: Model,
	options: SimpleStreamOptions,
): string {
	const base = azure_base_url(model, options);

	const version =
		(options.env?.AZURE_OPENAI_API_VERSION ?? '').trim() ||
		azure_default_api_version;

	const url = new URL(
		base.endsWith('/responses') ? base : `${base}/responses`,
	);

	if (!url.searchParams.has('api-version'))
		url.searchParams.set('api-version', version);

	return url.toString();
}

function request_url(
	model: Model,
	options: SimpleStreamOptions,
): string {
	if (model.api === 'openai-codex-responses')
		return codex_url(model.baseUrl);

	if (model.api === 'azure-openai-responses')
		return azure_url(model, options);

	return responses_url(model.baseUrl);
}

function has_auth_header(
	headers: Record<string, string | null> | undefined,
): boolean {
	for (const [name, value] of Object.entries(headers ?? {})) {
		const lowered = name.toLowerCase();

		if (
			(lowered === 'authorization' ||
				lowered === 'cf-aig-authorization') &&
			value !== null &&
			value.trim() !== ''
		)
			return true;
	}

	return false;
}

/** The account id Codex puts in `chatgpt-account-id`, read from the token's claims. */
function account_id(token: string): string {
	const parts = token.split('.');

	if (parts.length === 3 && parts[1] !== undefined) {
		try {
			const claims: unknown = JSON.parse(
				Buffer.from(parts[1], 'base64url').toString('utf8'),
			);

			if (is_object(claims)) {
				const claim = claims[codex_account_claim];

				const nested = is_object(claim)
					? text_of(claim.chatgpt_account_id)
					: undefined;

				const direct = text_of(claims.chatgpt_account_id);

				if (nested !== undefined) return nested;

				if (direct !== undefined) return direct;
			}
		} catch {
			// Reported below: the token carries no readable account claim.
		}
	}

	throw new Error(
		'Failed to read the ChatGPT account id from the Codex token',
	);
}

/** Outgoing request headers, keyed by lowercase name. */
interface RequestHeaders {
	[name: string]: string;
}

/**
 * A credential sent straight to OpenAI that is not an API key (`sk-…`) is a
 * Sign in with ChatGPT access token. That endpoint rejects request fields an
 * API key request accepts, such as `max_output_tokens`.
 */
function is_chatgpt_sign_in(
	model: Model,
	options: SimpleStreamOptions,
): boolean {
	const api_key = options.apiKey;

	return (
		model.provider === 'openai' &&
		model.baseUrl === 'https://api.openai.com/v1' &&
		api_key !== undefined &&
		!api_key.startsWith('sk-')
	);
}

/**
 * Auth headers per route. `post_json` merges `model.headers` and then
 * `options.headers` over these, so a host that supplies its own credential
 * suppresses ours by setting an empty or null header.
 */
function request_headers(
	model: Model,
	options: SimpleStreamOptions,
	session_id: string | undefined,
	compat: ResponsesCompat,
): RequestHeaders {
	const api_key = options.apiKey ?? '';

	const headers: RequestHeaders = {
		accept: 'text/event-stream',
	};

	if (model.api === 'openai-codex-responses') {
		if (api_key === '')
			throw new Error(`No API key for provider: ${model.provider}`);
		headers.authorization = `Bearer ${api_key}`;
		headers['chatgpt-account-id'] = account_id(api_key);
		headers['OpenAI-Beta'] = codex_beta_header;
		headers.originator = codex_originator;
	} else if (model.api === 'azure-openai-responses') {
		if (api_key === '')
			throw new Error(`No API key for provider: ${model.provider}`);
		headers['api-key'] = api_key;
	} else if (api_key !== '') {
		headers.authorization = `Bearer ${api_key}`;
	} else if (!has_auth_header(options.headers)) {
		throw new Error(`No API key for provider: ${model.provider}`);
	}

	if (session_id !== undefined) {
		const session = clamp_cache_key(session_id);

		if (compat.session_affinity_format === 'openrouter') {
			headers['x-session-id'] = session;
		} else {
			headers['session-id'] = session;
			headers['x-client-request-id'] = session;
		}
	}

	return headers;
}

// ---------------------------------------------------------------------------
// Request conversion
// ---------------------------------------------------------------------------

/** Developer when the model reasons and the route takes that role, else system. */
function instruction_role(
	model: Model,
	compat: ResponsesCompat,
): string {
	return model.reasoning && compat.supports_developer_role
		? 'developer'
		: 'system';
}

/**
 * Text of one system message. Sections ride after the content; a later message
 * names the section it changes so the model can tie it to the leading prompt.
 */
function system_text(
	message: SystemMessage,
	leading: boolean,
): string {
	const parts: string[] = [];
	const text = content_text(message.content).trim();

	if (text !== '') parts.push(text);

	for (const [name, value] of Object.entries(
		message.sections ?? {},
	)) {
		if (value === null) continue;
		parts.push(
			leading
				? value
				: `System prompt section "${name}" is now:\n\n${value}`,
		);
	}

	return parts.join('\n\n');
}

function data_url(image: ImageContent): string {
	return `data:${image.mimeType};base64,${image.data}`;
}

function user_item(
	model: Model,
	message: UserMessage,
): WireObject | undefined {
	if (!Array.isArray(message.content)) {
		if (message.content.trim() === '') return undefined;

		return {
			role: 'user',
			content: [{ type: 'input_text', text: message.content }],
		};
	}

	const content: WireObject[] = [];

	for (const block of message.content) {
		if (block.type === 'image') {
			if (!model.input.includes('image')) {
				content.push({
					type: 'input_text',
					text: user_image_placeholder,
				});
				continue;
			}

			content.push({
				type: 'input_image',
				detail: 'auto',
				image_url: data_url(block),
			});
			continue;
		}

		if (block.text.trim() === '') continue;
		content.push({ type: 'input_text', text: block.text });
	}

	if (content.length === 0) return undefined;

	return { role: 'user', content };
}

/**
 * A replay id stays within what OpenAI accepts: 64 characters of letters,
 * digits, `_` and `-`. A call id and its server item id are replayed together as
 * `call_id|item_id`.
 */
function normalize_id(value: string): string {
	return value
		.replace(/[^A-Za-z0-9_-]/g, '_')
		.slice(0, max_id_length)
		.replace(/_+$/, '');
}

interface SplitCallId {
	call_id: string;
	item_id: string;
}

function split_call_id(id: string): SplitCallId {
	const [call_id = '', item_id = ''] = id.split('|');

	return {
		call_id:
			normalize_id(call_id) !== ''
				? normalize_id(call_id)
				: normalize_id(item_id),
		item_id: normalize_id(item_id),
	};
}

interface TextSignature {
	id?: string;
	phase?: string;
}

interface TextSignatureRecord extends TextSignature {
	v: 1;
	id: string;
}

function read_text_signature(
	signature: string | undefined,
): TextSignature | undefined {
	if (signature === undefined || !signature.startsWith('{'))
		return undefined;

	try {
		const value: unknown = JSON.parse(signature);

		if (!is_object(value)) return undefined;
		const id = text_of(value.id);
		const phase = text_of(value.phase);

		const parsed: TextSignature = {};

		if (id !== undefined) parsed.id = id;

		if (phase !== undefined) parsed.phase = phase;

		return parsed;
	} catch {
		return undefined;
	}
}

function write_text_signature(
	id: string,
	phase: string | undefined,
): string {
	const signature: TextSignatureRecord = { v: 1, id };

	if (phase !== undefined) signature.phase = phase;

	return JSON.stringify(signature);
}

function function_call_item(
	call: ToolCall,
	same_model: boolean,
): WireObject {
	const { call_id, item_id } = split_call_id(call.id);

	const item: WireObject = {
		type: 'function_call',
		call_id,
		name: call.name,
		arguments: JSON.stringify(call.arguments),
		status: 'completed',
	};

	// The server pairs an item id with the reasoning item it followed, so a
	// replay under another model drops the id rather than mismatching it.
	if (same_model && item_id !== '')
		item.id = item_id.startsWith('fc_')
			? item_id
			: normalize_id(`fc_${item_id}`);

	if (same_model && call.namespace !== undefined)
		item.namespace = call.namespace;

	return item;
}

function assistant_items(
	model: Model,
	message: AssistantMessage,
): WireObject[] {
	const items: WireObject[] = [];

	const same_provider =
		message.provider === model.provider && message.api === model.api;

	const same_model = same_provider && message.model === model.id;
	let text_blocks = 0;

	for (const block of message.content) {
		if (block.type === 'thinking') {
			// Encrypted reasoning is only meaningful to the organisation and API it
			// came from; replaying it elsewhere invites a rejected prefix.
			if (!same_provider || block.thinkingSignature === undefined)
				continue;
			let item: unknown;

			try {
				item = JSON.parse(block.thinkingSignature);
			} catch {
				continue;
			}

			if (is_object(item)) items.push(item);
			continue;
		}

		if (block.type === 'text') {
			if (block.text === '') continue;
			const signature = read_text_signature(block.textSignature);

			const fallback =
				text_blocks === 0
					? `msg_${items.length}`
					: `msg_${items.length}_${text_blocks}`;

			text_blocks++;

			const item: WireObject = {
				type: 'message',
				role: 'assistant',
				status: 'completed',
				id:
					signature?.id !== undefined
						? normalize_id(signature.id)
						: fallback,
				content: [
					{ type: 'output_text', text: block.text, annotations: [] },
				],
			};

			if (signature?.phase !== undefined)
				item.phase = signature.phase;

			items.push(item);
			continue;
		}

		items.push(function_call_item(block, same_model));
	}

	return items;
}

/** Tool output as text, or as text and images when the model takes images. */
function tool_output(
	model: Model,
	content: ToolResultMessage['content'],
): string | WireObject[] {
	const text = content
		.filter((block) => block.type === 'text')
		.map((block) => block.text)
		.join('\n');

	const images = content.filter(
		(block): block is ImageContent => block.type === 'image',
	);

	const has_text = text.trim() !== '';

	if (images.length === 0 || !model.input.includes('image')) {
		if (has_text) return text;

		return images.length > 0
			? tool_image_only_placeholder
			: no_tool_output;
	}

	const parts: WireObject[] = [];

	if (has_text) parts.push({ type: 'input_text', text });

	for (const image of images)
		parts.push({
			type: 'input_image',
			detail: 'auto',
			image_url: data_url(image),
		});

	return parts;
}

function tool_result_item(
	model: Model,
	message: ToolResultMessage,
): WireObject {
	const { call_id } = split_call_id(message.toolCallId);

	return {
		type: 'function_call_output',
		call_id,
		output: tool_output(model, message.content),
	};
}

/**
 * The notice that precedes a later tool batch. Without it a model reads the
 * batch as the complete tool set; a re-declared name stays available and its
 * latest definition wins.
 */
const incremental_tools_notice =
	'This is an incremental tools update. Previously declared tools remain available unless explicitly marked unavailable. A tool declared again here is available again, and its latest definition replaces the earlier one.';

function removal_notice(names: string[]): string {
	return `The following tools are no longer available. Do not call them:\n${names.map((name) => `- ${name}`).join('\n')}`;
}

/**
 * Tools that become available partway through the transcript. A host that
 * accepts `additional_tools` items gets them in place; a host that does not is
 * left with the top-level `tools` request field and cannot express the change.
 */
function append_tool_changes(
	items: WireObject[],
	model: Model,
	compat: ResponsesCompat,
	message: SystemMessage,
	declared: boolean,
): boolean {
	const added = message.toolsAdded ?? [];
	const added_names = new Set(added.map((tool) => tool.name));

	const removed = (message.toolsRemoved ?? [])
		.map((tool) => tool.name)
		.filter((name) => !added_names.has(name));

	if (!compat.supports_additional_tools) return declared;

	if (added.length > 0) {
		if (declared)
			items.push({
				role: instruction_role(model, compat),
				content: incremental_tools_notice,
			});
		items.push({
			type: 'additional_tools',
			role: instruction_role(model, compat),
			tools: convert_tools(added, compat),
		});
		declared = true;
	}

	if (removed.length > 0)
		items.push({
			role: instruction_role(model, compat),
			content: removal_notice(removed),
		});

	return declared;
}

/** The transcript as `input` items, in order. */
function convert_input(
	model: Model,
	compat: ResponsesCompat,
	messages: Message[],
): WireObject[] {
	const items: WireObject[] = [];
	const role = instruction_role(model, compat);
	let leading_system = true;
	let declared_tools = false;

	for (const message of messages) {
		if (message.role === 'system') {
			// On routes that support in-place declarations, the initial batch
			// belongs in the transcript too. Top-level tools cannot be replaced.
			if (leading_system && compat.inline_tools)
				declared_tools = append_tool_changes(
					items,
					model,
					compat,
					message,
					declared_tools,
				);
			const text = system_text(message, leading_system);

			if (text !== '') items.push({ role, content: text });

			if (!leading_system)
				declared_tools = append_tool_changes(
					items,
					model,
					compat,
					message,
					declared_tools,
				);
			leading_system = false;
			continue;
		}

		if (message.role === 'user') {
			const item = user_item(model, message);

			if (item !== undefined) items.push(item);
			continue;
		}

		if (message.role === 'assistant') {
			items.push(...assistant_items(model, message));
			continue;
		}

		items.push(tool_result_item(model, message));
	}

	return items;
}

function convert_tools(
	tools: Tool[],
	compat: ResponsesCompat,
): WireObject[] {
	return tools.map((tool) => ({
		type: 'function',
		name: tool.name,
		description: tool.description,
		...openai_tool_schema(tool, compat.supports_strict_mode),
	}));
}

/** Tools for this request: `Context.tools` plus any a system message declares. */
function request_tools(context: Context): Tool[] {
	const tools: Tool[] = [...(context.tools ?? [])];

	for (const message of context.messages) {
		if (message.role !== 'system') continue;

		for (const tool of message.toolsAdded ?? []) {
			const existing = tools.findIndex(
				(candidate) => candidate.name === tool.name,
			);

			if (existing === -1) tools.push(tool);
			else tools[existing] = tool;
		}
	}

	return tools;
}

function add_include(body: WireObject, value: string): void {
	const existing: string[] = [];

	if (Array.isArray(body.include)) {
		for (const entry of body.include) {
			if (is_string(entry)) existing.push(entry);
		}
	}

	if (!existing.includes(value)) existing.push(value);
	body.include = existing;
}

/**
 * `reasoning.effort` for the requested level, plus the summary and the
 * encrypted reasoning that keep a stateless conversation continuous. A model
 * whose `off` mapping is null always reasons, and then sends no field at all.
 */
function apply_reasoning(
	body: WireObject,
	model: Model,
	options: SimpleStreamOptions,
): void {
	if (!model.reasoning) return;

	const requested = options.reasoning;

	const level =
		requested === undefined
			? 'off'
			: clamp_thinking_level(model, requested);

	if (level !== 'off') {
		const mapped = model.thinkingLevelMap?.[level];
		body.reasoning = {
			effort: is_string(mapped) ? mapped : level,
			summary: 'auto',
		};
		add_include(body, encrypted_reasoning);

		return;
	}

	// No level was asked for, so the model's own `off` mapping decides; null
	// means it has no such level.
	const off = model.thinkingLevelMap?.off;

	if (off !== null)
		body.reasoning = {
			effort: is_string(off) ? off : 'none',
		};

	if (model.provider === 'xai')
		add_include(body, encrypted_reasoning);
}

function apply_sampling(
	body: WireObject,
	model: Model,
	options: SimpleStreamOptions,
): void {
	const level = clamp_thinking_level(
		model,
		options.reasoning ?? 'off',
	);

	const merged: WireObject = {
		...model.samplingParams,
		...model.samplingParamsByThinkingLevel?.[level],
		...options.samplingParams,
	};

	if (Object.keys(merged).length > 0) Object.assign(body, merged);
}

function build_body(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	compat: ResponsesCompat,
): WireObject {
	const messages = normalize_context(context).messages;
	const codex = model.api === 'openai-codex-responses';

	const body: WireObject = {
		model:
			model.api === 'azure-openai-responses'
				? azure_deployment(model, options)
				: model.id,
		input: convert_input(model, compat, messages),
		stream: true,
		store: false,
		...cache_fields(model, options, compat),
	};

	if (
		options.maxTokens !== undefined &&
		options.maxTokens > 0 &&
		compat.supports_max_output_tokens &&
		!is_chatgpt_sign_in(model, options)
	) {
		body.max_output_tokens = Math.max(
			Math.floor(options.maxTokens),
			minimum_output_tokens,
		);
	}

	if (options.temperature !== undefined)
		body.temperature = options.temperature;

	if (!compat.inline_tools) {
		const tools = request_tools(context);

		if (tools.length > 0) body.tools = convert_tools(tools, compat);
	}

	if (codex) {
		// Codex streams stateless and pins these itself; the system prompt stays in
		// the leading developer item because top-level instructions are appended
		// after `input` and break prompt-cache reuse.
		body.text = { verbosity: codex_verbosity };
		body.include = [encrypted_reasoning];
		body.tool_choice = options.toolChoice ?? 'auto';
		body.parallel_tool_calls = true;
	} else if (options.toolChoice !== undefined) {
		body.tool_choice = options.toolChoice;
	}

	apply_reasoning(body, model, options);
	apply_sampling(body, model, options);

	return body;
}

// ---------------------------------------------------------------------------
// Stream
// ---------------------------------------------------------------------------

interface Slot {
	type: 'thinking' | 'text' | 'toolCall';
	index: number;
	block: TextContent | ThinkingContent | ToolCall;
	/** Argument text received so far for a tool call. */
	args: string;
}

interface StreamState {
	model: Model;
	reply: AssistantMessage;
	emit: Emit;
	slots: Map<number, Slot>;
	reasoning_by_id: Map<string, ThinkingContent>;
	unfinished: Set<ToolCall>;
	saw_terminal: boolean;
}

function content_index(
	state: StreamState,
	block: TextContent | ThinkingContent | ToolCall,
): number {
	return state.reply.content.indexOf(block);
}

function block_at_index(
	state: StreamState,
	output_index: number,
	type: Slot['type'],
): Slot | undefined {
	const slot = state.slots.get(output_index);

	return slot?.type === type ? slot : undefined;
}

function create_slot(
	state: StreamState,
	output_index: number,
	item: WireObject,
): Slot | undefined {
	const type = text_of(item.type);

	if (type === 'reasoning') {
		const block: ThinkingContent = { type: 'thinking', thinking: '' };
		state.reply.content.push(block);

		const slot: Slot = {
			type: 'thinking',
			index: content_index(state, block),
			block,
			args: '',
		};

		state.slots.set(output_index, slot);
		state.emit({
			type: 'thinking_start',
			contentIndex: slot.index,
			partial: state.reply,
		});

		return slot;
	}

	if (type === 'message') {
		const block: TextContent = { type: 'text', text: '' };
		state.reply.content.push(block);

		const slot: Slot = {
			type: 'text',
			index: content_index(state, block),
			block,
			args: '',
		};

		state.slots.set(output_index, slot);
		state.emit({
			type: 'text_start',
			contentIndex: slot.index,
			partial: state.reply,
		});

		return slot;
	}

	if (type === 'function_call') {
		const call_id = text_of(item.call_id) ?? '';
		const item_id = text_of(item.id);

		const block: ToolCall = {
			type: 'toolCall',
			id: item_id !== undefined ? `${call_id}|${item_id}` : call_id,
			name: text_of(item.name) ?? '',
			arguments: {},
		};

		state.reply.content.push(block);
		state.unfinished.add(block);

		const slot: Slot = {
			type: 'toolCall',
			index: content_index(state, block),
			block,
			args: '',
		};

		state.slots.set(output_index, slot);
		state.emit({
			type: 'toolcall_start',
			contentIndex: slot.index,
			partial: state.reply,
		});

		return slot;
	}

	return undefined;
}

/** The longest prefix of a JSON object that closes into valid JSON, for live display. */
function close_json(text: string): string | undefined {
	const open: string[] = [];
	let in_string = false;
	let escaped = false;

	for (const character of text) {
		if (in_string) {
			if (escaped) escaped = false;
			else if (character === '\\') escaped = true;
			else if (character === '"') in_string = false;
			continue;
		}

		if (character === '"') in_string = true;
		else if (character === '{' || character === '[')
			open.push(character);
		else if (character === '}' || character === ']') open.pop();
	}

	if (escaped) return undefined;
	let closed = in_string ? `${text}"` : text;

	for (let index = open.length - 1; index >= 0; index--)
		closed += open[index] === '{' ? '}' : ']';

	return closed;
}

function partial_object(text: string): JsonObject | undefined {
	const closed = close_json(text);

	if (closed === undefined) return undefined;

	try {
		const value: unknown = JSON.parse(closed);

		// SAFETY: JSON.parse only yields JSON values, and this one is an object.
		return is_object(value) ? (value as JsonObject) : undefined;
	} catch {
		return undefined;
	}
}

interface ParsedToolArguments {
	arguments: JsonObject;
	error?: string;
}

function tool_arguments(text: string): ParsedToolArguments {
	if (text.trim() === '') return { arguments: {} };

	try {
		const value: unknown = JSON.parse(text);

		if (is_object(value)) {
			// SAFETY: JSON.parse only yields JSON values, and this one is an object.
			return { arguments: value as JsonObject };
		}

		return {
			arguments: {},
			error: `Expected a JSON object for tool arguments\n\nReceived arguments:\n${text}`,
		};
	} catch (error) {
		const message =
			error instanceof Error ? error.message : String(error);

		return {
			arguments: {},
			error: `${message}\n\nReceived arguments:\n${text}`,
		};
	}
}

/** Record argument text as it arrives, growing the call's live argument object. */
function set_arguments(
	state: StreamState,
	slot: Slot,
	text: string,
): void {
	const block = slot.block;

	if (block.type !== 'toolCall' || slot.args === text) return;

	const delta = text.startsWith(slot.args)
		? text.slice(slot.args.length)
		: text;

	slot.args = text;
	const partial = partial_object(text);

	if (partial !== undefined) block.arguments = partial;

	if (delta !== '')
		state.emit({
			type: 'toolcall_delta',
			contentIndex: slot.index,
			delta,
			partial: state.reply,
		});
}

function push_thinking(
	state: StreamState,
	slot: Slot,
	delta: string,
): void {
	if (slot.block.type !== 'thinking' || delta === '') return;

	slot.block.thinking += delta;
	state.emit({
		type: 'thinking_delta',
		contentIndex: slot.index,
		delta,
		partial: state.reply,
	});
}

function push_text(
	state: StreamState,
	slot: Slot,
	delta: string,
): void {
	if (slot.block.type !== 'text' || delta === '') return;

	slot.block.text += delta;
	state.emit({
		type: 'text_delta',
		contentIndex: slot.index,
		delta,
		partial: state.reply,
	});
}

function finish_thinking(
	state: StreamState,
	output_index: number,
	item: WireObject,
): void {
	const slot = state.slots.get(output_index);

	if (slot?.block.type !== 'thinking') return;

	const summary = Array.isArray(item.summary) ? item.summary : [];
	const content = Array.isArray(item.content) ? item.content : [];

	const summary_text = summary
		.map((part) =>
			is_object(part) ? (text_of(part.text) ?? '') : '',
		)
		.join('\n\n');

	const content_text_value = content
		.map((part) =>
			is_object(part) ? (text_of(part.text) ?? '') : '',
		)
		.join('\n\n');

	slot.block.thinking =
		summary_text !== ''
			? summary_text
			: content_text_value !== ''
				? content_text_value
				: slot.block.thinking;
	slot.block.thinkingSignature = JSON.stringify(item);
	const item_id = text_of(item.id);

	if (item_id !== undefined)
		state.reasoning_by_id.set(item_id, slot.block);

	state.emit({
		type: 'thinking_end',
		contentIndex: slot.index,
		content: slot.block.thinking,
		partial: state.reply,
	});
	state.slots.delete(output_index);
}

function finish_text(
	state: StreamState,
	output_index: number,
	item: WireObject,
): void {
	const slot = state.slots.get(output_index);

	if (slot?.block.type !== 'text') return;

	const parts = Array.isArray(item.content) ? item.content : [];

	const text = parts
		.map((part) => {
			if (!is_object(part)) return '';

			return text_of(part.text) ?? text_of(part.refusal) ?? '';
		})
		.join('');

	if (text !== '') slot.block.text = text;

	const item_id = text_of(item.id);

	if (item_id !== undefined)
		slot.block.textSignature = write_text_signature(
			item_id,
			text_of(item.phase),
		);

	state.emit({
		type: 'text_end',
		contentIndex: slot.index,
		content: slot.block.text,
		partial: state.reply,
	});
	state.slots.delete(output_index);
}

function finish_call(
	state: StreamState,
	output_index: number,
	item: WireObject,
): void {
	const slot = state.slots.get(output_index);

	if (slot?.block.type !== 'toolCall') return;

	const block = slot.block;
	set_arguments(state, slot, text_of(item.arguments) ?? slot.args);
	const parsed = tool_arguments(slot.args);
	block.arguments = parsed.arguments;

	if (parsed.error !== undefined) block.argumentsError = parsed.error;
	else delete block.argumentsError;

	const call_id = text_of(item.call_id);
	const item_id = text_of(item.id);

	if (call_id !== undefined)
		block.id =
			item_id !== undefined ? `${call_id}|${item_id}` : call_id;

	const item_name = text_of(item.name);

	if (item_name !== undefined) block.name = item_name;

	if (is_string(item.namespace)) block.namespace = item.namespace;

	state.unfinished.delete(block);
	state.emit({
		type: 'toolcall_end',
		contentIndex: slot.index,
		toolCall: block,
		partial: state.reply,
	});
	state.slots.delete(output_index);
}

function apply_usage(state: StreamState, response: WireObject): void {
	const usage = response.usage;

	if (!is_object(usage)) return;

	const input_details = is_object(usage.input_tokens_details)
		? usage.input_tokens_details
		: {};

	const output_details = is_object(usage.output_tokens_details)
		? usage.output_tokens_details
		: {};

	const cache_read = number_at(input_details, 'cached_tokens') ?? 0;

	const cache_write =
		number_at(input_details, 'cache_write_tokens') ?? 0;

	const reasoning =
		number_at(output_details, 'reasoning_tokens') ?? 0;

	const input_tokens = number_at(usage, 'input_tokens') ?? 0;

	const tokens: Pick<Usage, 'input' | 'output'> & Partial<Usage> = {
		// The provider counts cached and cache-write tokens inside `input_tokens`.
		input: Math.max(0, input_tokens - cache_read - cache_write),
		output: number_at(usage, 'output_tokens') ?? 0,
		cacheRead: cache_read,
		cacheWrite: cache_write,
	};

	if (reasoning > 0) tokens.reasoning = reasoning;

	set_usage(state.reply, state.model, tokens);
}

/**
 * Azure can withhold `reasoning.encrypted_content` from
 * `output_item.done` and send it only in the terminal response; without the
 * backfill the next stateless turn loses the reasoning it must replay.
 */
function backfill_reasoning(
	state: StreamState,
	response: WireObject,
): void {
	const output = response.output;

	if (!Array.isArray(output)) return;

	for (const value of output) {
		const item = v.safeParse(wire_object, value);

		if (item.success) backfill_item(state, item.output);
	}
}

/** Add the terminal response's encrypted reasoning to one replayed item. */
function backfill_item(state: StreamState, value: WireObject): void {
	if (text_of(value.type) !== 'reasoning') return;

	const item_id = text_of(value.id);
	const encrypted = text_of(value.encrypted_content);

	if (item_id === undefined || encrypted === undefined) return;
	const block = state.reasoning_by_id.get(item_id);

	if (block?.thinkingSignature === undefined) return;

	let stored: unknown;

	try {
		stored = JSON.parse(block.thinkingSignature);
	} catch {
		return;
	}

	if (
		!is_object(stored) ||
		text_of(stored.encrypted_content) !== undefined
	)
		return;
	block.thinkingSignature = JSON.stringify({
		...stored,
		encrypted_content: encrypted,
	});
}

interface StopReasonMapping {
	stop_reason: 'stop' | 'length' | 'toolUse' | 'error';
	error?: string;
}

function map_stop_reason(
	status: string | undefined,
): StopReasonMapping {
	switch (status) {
		case 'completed':
			return { stop_reason: 'stop' };
		case 'incomplete':
			return { stop_reason: 'length' };
		case 'failed':
		case 'cancelled':
			return { stop_reason: 'error' };
		case 'in_progress':
		case 'queued':
			return {
				stop_reason: 'error',
				error: `Response ended while ${status}`,
			};
		default:
			return {
				stop_reason: 'error',
				error: `Response ended without a status${status === undefined ? '' : `: ${status}`}`,
			};
	}
}

function finish_response(
	state: StreamState,
	response: WireObject,
): void {
	state.saw_terminal = true;
	backfill_reasoning(state, response);

	const id = text_of(response.id);

	if (id !== undefined) state.reply.responseId = id;
	const response_model = text_of(response.model);

	if (
		response_model !== undefined &&
		response_model !== state.model.id
	)
		state.reply.responseModel = response_model;

	apply_usage(state, response);

	const status = text_of(response.status);

	const incomplete = is_object(response.incomplete_details)
		? text_of(response.incomplete_details.reason)
		: undefined;

	state.reply.rawStopReason =
		incomplete !== undefined
			? `${status ?? 'incomplete'}.${incomplete}`
			: status;

	if (
		status === 'incomplete' &&
		incomplete !== undefined &&
		incomplete !== 'max_output_tokens'
	) {
		state.reply.stopReason = 'error';
		state.reply.errorMessage = `Response incomplete: ${incomplete}`;
	} else {
		const mapped = map_stop_reason(status);
		state.reply.stopReason = mapped.stop_reason;

		if (mapped.error !== undefined)
			state.reply.errorMessage = mapped.error;
	}

	// Codex reports whether the model ended its turn on the terminal response.
	if (is_boolean(response.end_turn))
		state.reply.endTurn = response.end_turn;

	if (
		state.reply.stopReason === 'stop' &&
		state.reply.content.some((block) => block.type === 'toolCall')
	) {
		state.reply.stopReason = 'toolUse';
	}
}

function fail_response(
	state: StreamState,
	response: WireObject,
	fallback: string,
): void {
	state.saw_terminal = true;
	apply_usage(state, response);

	const error: WireObject = is_object(response.error)
		? response.error
		: {};

	const code = text_of(error.code);
	const message = text_of(error.message);

	state.reply.stopReason = 'error';
	state.reply.rawStopReason = text_of(response.status);
	state.reply.error_kind = error_kind(response);
	state.reply.errorMessage =
		message ??
		(code !== undefined ? `${code}: ${fallback}` : fallback);
}

function handle_event(state: StreamState, data: string): void {
	const raw = data.trim();

	if (raw === '' || raw === '[DONE]') return;

	let payload: unknown;

	try {
		payload = JSON.parse(raw);
	} catch {
		throw new Error(
			`Malformed OpenAI Responses stream event: ${raw.slice(0, 120)}`,
		);
	}

	if (!is_object(payload))
		throw new Error(
			`Malformed OpenAI Responses stream event: ${raw.slice(0, 120)}`,
		);

	const type = text_of(payload.type);

	if (type === undefined) return;

	switch (type) {
		case 'response.created':
		case 'response.in_progress': {
			if (!is_object(payload.response)) return;
			const id = text_of(payload.response.id);

			if (id !== undefined) state.reply.responseId = id;
			const response_model = text_of(payload.response.model);

			if (
				response_model !== undefined &&
				response_model !== state.model.id
			)
				state.reply.responseModel = response_model;

			return;
		}

		case 'response.output_item.added': {
			const index = number_at(payload, 'output_index');

			if (index === undefined || !is_object(payload.item)) return;
			create_slot(state, index, payload.item);

			return;
		}

		case 'response.reasoning_summary_text.delta':
		case 'response.reasoning_text.delta': {
			const index = number_at(payload, 'output_index');
			const delta = text_of(payload.delta);

			if (index === undefined || delta === undefined) return;
			const slot = block_at_index(state, index, 'thinking');

			if (slot !== undefined) push_thinking(state, slot, delta);

			return;
		}

		case 'response.reasoning_summary_part.done': {
			const index = number_at(payload, 'output_index');

			if (index === undefined) return;
			const slot = block_at_index(state, index, 'thinking');

			if (slot !== undefined) push_thinking(state, slot, '\n\n');

			return;
		}

		case 'response.output_text.delta':
		case 'response.refusal.delta': {
			const index = number_at(payload, 'output_index');
			const delta = text_of(payload.delta);

			if (index === undefined || delta === undefined) return;
			const slot = block_at_index(state, index, 'text');

			if (slot !== undefined) push_text(state, slot, delta);

			return;
		}

		case 'response.function_call_arguments.delta': {
			const index = number_at(payload, 'output_index');
			const delta = text_of(payload.delta);

			if (index === undefined || delta === undefined) return;
			const slot = block_at_index(state, index, 'toolCall');

			if (slot !== undefined)
				set_arguments(state, slot, slot.args + delta);

			return;
		}

		case 'response.function_call_arguments.done': {
			const index = number_at(payload, 'output_index');
			const args = text_of(payload.arguments);

			if (index === undefined || args === undefined) return;
			const slot = block_at_index(state, index, 'toolCall');

			if (slot !== undefined) set_arguments(state, slot, args);

			return;
		}

		case 'response.output_item.done': {
			const index = number_at(payload, 'output_index');

			if (index === undefined || !is_object(payload.item)) return;
			const item_type = text_of(payload.item.type);

			// A server that skips `output_item.added` still delivers the whole item here.
			if (!state.slots.has(index))
				create_slot(state, index, payload.item);

			if (item_type === 'reasoning')
				finish_thinking(state, index, payload.item);
			else if (item_type === 'message')
				finish_text(state, index, payload.item);
			else if (item_type === 'function_call')
				finish_call(state, index, payload.item);

			return;
		}

		case 'response.completed':
		case 'response.incomplete':
		case 'response.done': {
			if (!is_object(payload.response)) {
				state.saw_terminal = true;
				state.reply.stopReason = 'error';
				state.reply.errorMessage = `Response event carried no response object: ${type}`;

				return;
			}

			finish_response(state, payload.response);

			return;
		}

		case 'response.failed': {
			fail_response(
				state,
				is_object(payload.response) ? payload.response : {},
				'OpenAI Responses request failed',
			);

			return;
		}

		case 'error': {
			const nested: WireObject = is_object(payload.error)
				? payload.error
				: {};

			const code = text_of(payload.code) ?? text_of(nested.code);

			const message =
				text_of(payload.message) ??
				text_of(nested.message) ??
				'Unknown error';

			throw new ProviderResponseError(
				code !== undefined
					? `Error Code ${code}: ${message}`
					: `OpenAI Responses error: ${message}`,
				payload,
			);
		}

		default:
			// content_part, annotation and reasoning_part events carry nothing the
			// reply needs: the completed item has the final text.
			return;
	}
}

// ---------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------

export async function responses(
	model: Model,
	context: Context,
	options: SimpleStreamOptions,
	emit: Emit,
): Promise<AssistantMessage> {
	const compat = compat_for(model);
	const retention = cache_retention(options);

	const session_id =
		retention === 'none' ? undefined : options.sessionId;

	const headers = request_headers(model, options, session_id, compat);
	const body = build_body(model, context, options, compat);
	const reply = reply_for(model);
	reply.stopReason = 'pending';

	const response = await post_json(
		request_url(model, options),
		body,
		headers,
		model,
		options,
	);

	const state: StreamState = {
		model,
		reply,
		emit,
		slots: new Map(),
		reasoning_by_id: new Map(),
		unfinished: new Set(),
		saw_terminal: false,
	};

	for await (const frame of sse(response, options.signal)) {
		handle_event(state, frame.data);
	}

	if (options.signal?.aborted === true)
		throw abort_error(options.signal);

	if (!state.saw_terminal)
		throw new Error(
			'OpenAI Responses stream ended before a terminal response event',
		);

	if (state.reply.stopReason === 'toolUse') {
		const unfinished = [...state.unfinished][0];

		if (unfinished !== undefined) {
			throw new Error(
				`OpenAI Responses stream completed with an unfinished tool call: ${unfinished.name} (${unfinished.id})`,
			);
		}
	}

	return state.reply;
}
