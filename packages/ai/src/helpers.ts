/**
 * Provider-independent helpers: thinking levels, message text, tool-call
 * validation, request normalization, ordered ids, and the classification of
 * full-context and cut-off replies.
 *
 * The provider error strings below are facts about what providers send, taken
 * from the previous package's documented detection table; the code around them
 * is ours.
 */
import {
	Ajv,
	MissingRefError,
	type AnySchema,
	type ErrorObject,
	type ValidateFunction,
} from 'ajv';
import * as formats_module from 'ajv-formats';
import type {
	AssistantMessage,
	Context,
	ImageContent,
	JsonObject,
	JsonValue,
	Message,
	Model,
	ModelThinkingLevel,
	SystemMessage,
	TextContent,
	ThinkingContent,
	Tool,
	ToolCall,
} from './types.ts';

/** A block that message text can be read out of. */
type MessageBlock =
	| TextContent
	| ImageContent
	| ThinkingContent
	| ToolCall;

// ---------------------------------------------------------------------------
// Thinking levels
// ---------------------------------------------------------------------------

/** Every level a model can offer, weakest first. */
const thinking_levels: readonly ModelThinkingLevel[] = [
	'off',
	'minimal',
	'low',
	'medium',
	'high',
	'xhigh',
	'max',
];

/** Extended levels a model offers only when its map names a value for them. */
const mapped_only_levels: readonly ModelThinkingLevel[] = [
	'xhigh',
	'max',
];

/**
 * The thinking levels `model` offers, strongest last. A model without reasoning
 * offers `off` alone; a level mapped to `null` is unsupported, and the extended
 * levels are unsupported unless the map names a value for them.
 */
export function get_supported_thinking_levels(
	model: Model,
): ModelThinkingLevel[] {
	if (!model.reasoning) return ['off'];

	return thinking_levels.filter((level) => {
		const mapped = model.thinkingLevelMap?.[level];

		if (mapped === null) return false;

		if (mapped_only_levels.includes(level))
			return mapped !== undefined;

		return true;
	});
}

/**
 * `level` when `model` offers it, else the nearest offered level: the next
 * stronger one, then the next weaker one, then `off`.
 */
export function clamp_thinking_level(
	model: Model,
	level: ModelThinkingLevel,
): ModelThinkingLevel {
	return nearest_thinking_level(
		get_supported_thinking_levels(model),
		level,
	);
}

export function nearest_thinking_level(
	supported: readonly ModelThinkingLevel[],
	level: string,
): ModelThinkingLevel {
	const requested = thinking_levels.findIndex(
		(value) => value === level,
	);

	if (requested === -1) return supported[0] ?? 'off';

	for (
		let index = requested;
		index < thinking_levels.length;
		index++
	) {
		const candidate = thinking_levels[index];

		if (supported.includes(candidate)) return candidate;
	}

	for (let index = requested - 1; index >= 0; index--) {
		const candidate = thinking_levels[index];

		if (supported.includes(candidate)) return candidate;
	}

	return supported[0] ?? 'off';
}

// ---------------------------------------------------------------------------
// Message text
// ---------------------------------------------------------------------------

/**
 * The text of a message's content: a string as it is, else every text block
 * joined by `separator`. Thinking, image and tool-call blocks hold no text.
 */
export function content_text(
	content: string | readonly MessageBlock[],
	separator = '\n',
): string {
	if (!is_block_list(content)) return content;

	const parts: string[] = [];

	for (const block of content) {
		if (block.type === 'text') parts.push(block.text);
	}

	return parts.join(separator);
}

/** Whether message content is a list of blocks rather than one string. */
function is_block_list(
	content: string | readonly MessageBlock[],
): content is readonly MessageBlock[] {
	return Array.isArray(content);
}

// ---------------------------------------------------------------------------
// Request normalization
// ---------------------------------------------------------------------------

/** A context whose prompt and tools live on its leading system message. */
interface NormalizedContext {
	messages: Message[];
}

/**
 * Fold `Context.systemPrompt` and `Context.tools` into a leading system
 * message, so adapters read one transcript shape: a system message carries the
 * prompt as `content` and the tools as `toolsAdded`. Nothing is copied or
 * changed when the caller passes neither.
 */
export function normalize_context(
	context: Context,
): NormalizedContext {
	const prompt = context.systemPrompt ?? '';
	const tools = context.tools ?? [];
	const has_prompt = prompt.length > 0;
	const has_tools = tools.length > 0;

	if (!has_prompt && !has_tools)
		return { messages: context.messages };

	const leading: SystemMessage = {
		role: 'system',
		content: prompt,
		timestamp: 0,
	};

	if (has_tools) leading.toolsAdded = tools;

	return { messages: [leading, ...context.messages] };
}

// ---------------------------------------------------------------------------
// Ordered ids
// ---------------------------------------------------------------------------

const max_uuid_timestamp = 0xffffffffffff;
const max_uuid_sequence = (1n << 41n) - 1n;

/** Last timestamp this process generated without being handed one. */
let last_generated_timestamp = -1;

/** Counter for ids of one millisecond, seeded randomly on first use. */
let uuid_sequence: bigint | undefined;

/**
 * A time-ordered UUIDv7: 48 bits of milliseconds, version 7, then a counter for
 * ids of the same millisecond. A supplied `timestamp_ms` is used exactly, so a
 * caller can build a cohort of ids for one instant.
 */
export function uuidv7(timestamp_ms?: number): string {
	const requested = timestamp_ms ?? Date.now();

	if (
		!Number.isInteger(requested) ||
		requested < 0 ||
		requested > max_uuid_timestamp
	) {
		throw new RangeError(
			`uuidv7 timestamp must be an integer between 0 and ${max_uuid_timestamp}`,
		);
	}

	// A clock that jumps back must not hand out ids that sort before the ids
	// already generated for a later millisecond.
	const effective =
		timestamp_ms === undefined
			? Math.max(requested, last_generated_timestamp)
			: timestamp_ms;

	if (timestamp_ms === undefined)
		last_generated_timestamp = effective;

	const bytes = new Uint8Array(16);

	globalThis.crypto.getRandomValues(bytes);

	if (uuid_sequence === undefined) {
		uuid_sequence =
			(BigInt(bytes[1]) << 32n) |
			(BigInt(bytes[2]) << 24n) |
			(BigInt(bytes[3]) << 16n) |
			(BigInt(bytes[4]) << 8n) |
			BigInt(bytes[5]);
	} else {
		if (uuid_sequence === max_uuid_sequence) {
			throw new RangeError(
				'uuidv7 counter exhausted for one millisecond',
			);
		}

		uuid_sequence++;
	}

	const sequence = uuid_sequence;
	let remaining = BigInt(effective);

	for (let index = 5; index >= 0; index--) {
		bytes[index] = Number(remaining & 0xffn);
		remaining >>= 8n;
	}

	// Version 7 nibble, then the 41-bit counter: 12 bits in rand_a and 29 in the
	// top of rand_b, leaving the low bit of the last byte random.
	bytes[6] = 0x70 | Number((sequence >> 37n) & 0x0fn);
	bytes[7] = Number((sequence >> 29n) & 0xffn);
	bytes[8] = 0x80 | Number((sequence >> 23n) & 0x3fn);
	bytes[9] = Number((sequence >> 15n) & 0xffn);
	bytes[10] = Number((sequence >> 7n) & 0xffn);
	bytes[11] = Number((sequence & 0x7fn) << 1n) | (bytes[11] & 0x01);

	let hex = '';

	for (const byte of bytes) hex += byte.toString(16).padStart(2, '0');

	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// ---------------------------------------------------------------------------
// Overflow and cut-off replies
// ---------------------------------------------------------------------------

/**
 * Error text that means the request was too large for the model or the
 * endpoint's request limit. Each entry names the provider it came from; the
 * list is the documented detection table, kept together so one addition covers
 * every caller.
 */
const overflow_patterns: readonly RegExp[] = [
	/prompt (?:is )?too long/i, // Anthropic, z.ai
	/prompt exceeds max length/i, // z.ai CN endpoint
	/(?<![a-z0-9_])request_too_large(?![a-z0-9_])/i, // Anthropic byte-size code
	/decoded body exceeds \d+ bytes/i, // OpenCode Go request size
	/input is too long for requested model/i, // Amazon Bedrock
	/exceeds the context window/i, // OpenAI chat and responses
	/exceeds (?:the )?(?:model'?s )?maximum context length(?: of [\d,]+ tokens?|\s*\([\d,]+\))/i, // OpenAI-compatible proxies
	/context window exceeded/i, // LiteLLM pre-call check
	/input token count.*exceeds the maximum/i, // Google Gemini
	/maximum prompt length is \d+/i, // xAI
	/reduce the length of the messages/i, // Groq
	/maximum context length is \d+ tokens/i, // OpenRouter backends
	/exceeds (?:the )?maximum allowed input length of [\d,]+ tokens?/i, // OpenRouter Poolside
	/input \(\d+ tokens\) is longer than the model'?s context length \(\d+ tokens\)/i, // Together
	/exceeds the limit of \d+/i, // GitHub Copilot
	/exceeds the available context size/i, // llama.cpp server
	/greater than the context length/i, // LM Studio
	/context window exceeds limit/i, // MiniMax
	/exceeded model token limit/i, // Kimi for coding
	/too large for model with \d+ maximum context length/i, // Mistral
	/prompt has [\d,]+ tokens?, but the configured context size is [\d,]+ tokens?/i, // DS4
	/model_context_window_exceeded/i, // z.ai finish_reason in error text
	/prompt too long; exceeded (?:max )?context length/i, // Ollama
	/range of input length should be/i, // DashScope / Qwen
	/context[_ ]length[_ ]exceeded/i, // generic
	/too many tokens/i, // generic
	/token limit exceeded/i, // generic
	// A 413 is a request-size overflow whatever the body says, including the
	// formatted prefix providers add ("Some Provider API error (413): ...").
	/^(?:[\w -]+ API error \(413\):|413(?:\s|:|$))/i,
];

/**
 * Error text that rules out overflow: these errors mention tokens without the
 * request being too large.
 */
const non_overflow_patterns: readonly RegExp[] = [
	/^(Throttling error|Service unavailable):/i, // Bedrock's readable prefixes
	/rate limit/i,
	/too many requests/i,
];

/** Cerebras reports a request-size overflow with no body at all. */
const cerebras_bodyless_overflow =
	/^4(?:00|13)\s*(?:status code)?\s*\(no body\)/i;

/**
 * Whether `message` reports or shows a full context:
 *
 * - an error whose text matches a provider's overflow message;
 * - a successful stop whose input already exceeded `context_window` (some
 *   providers accept the request and answer anyway);
 * - a length stop with no output at all when the input filled
 *   `context_window` (providers that truncate the input to fit).
 */
export function is_context_overflow(
	message: AssistantMessage,
	context_window?: number,
): boolean {
	const error =
		message.stopReason === 'error' ? message.errorMessage : '';

	if (
		error &&
		!non_overflow_patterns.some((pattern) => pattern.test(error))
	) {
		if (overflow_patterns.some((pattern) => pattern.test(error))) {
			return true;
		}

		if (
			message.provider === 'cerebras' &&
			cerebras_bodyless_overflow.test(error)
		)
			return true;
	}

	if (!context_window) return false;

	const input_tokens = message.usage.input + message.usage.cacheRead;

	if (message.stopReason === 'stop')
		return input_tokens > context_window;

	// Truncated input can fill the window to just under its size.
	return (
		message.stopReason === 'length' &&
		message.usage.output === 0 &&
		input_tokens >= context_window * 0.99
	);
}

/**
 * Whether a length stop ended below the output limit the caller asked for, so a
 * bounded compact-and-retry may recover it. `desired_max_output` must be the
 * original limit, before any clamping for the context.
 */
export function is_recoverable_length(
	message: AssistantMessage,
	desired_max_output: number,
): boolean {
	return (
		message.stopReason === 'length' &&
		desired_max_output > 0 &&
		message.usage.output < desired_max_output
	);
}

// ---------------------------------------------------------------------------
// Tool argument validation
// ---------------------------------------------------------------------------

/** The callable export of a CommonJS module, as Node hands it to ESM. */
function plugin_from_commonjs<Plugin>(module: {
	default: unknown;
}): Plugin {
	// SAFETY: each caller below names the plugin type it imports by name.
	return module.default as Plugin;
}

/**
 * Whether a JSON value is an object rather than a list or a primitive. The
 * unboxing identity (`Object(value) === value`) is only true for objects.
 */
function is_json_object(value: JsonValue): value is JsonObject {
	return !Array.isArray(value) && Object(value) === value;
}

/**
 * Keywords whose value is checked data, not a schema to walk.
 */
const data_keywords = new Set([
	'const',
	'enum',
	'default',
	'examples',
	'example',
]);

/** What is compiled for one tool schema. */
interface CompiledSchema {
	validate: ValidateFunction;
	schema: JsonValue;
}

const compiled_schemas = new WeakMap<
	Tool['parameters'],
	CompiledSchema
>();

let default_ajv: Ajv | undefined;

function ajv(): Ajv {
	if (!default_ajv) {
		default_ajv = new Ajv({
			allErrors: true,
			// Models send "42" for a number and one value where an array is
			// declared; the tool then sees the shape its schema declares.
			coerceTypes: 'array',
			allowUnionTypes: true,
			strict: false,
		});

		plugin_from_commonjs<(instance: Ajv) => Ajv>(formats_module)(
			default_ajv,
		);
	}

	return default_ajv;
}

/** A copy of `schema` with every reference to `missing_ref` replaced by `false`. */
function close_reference(
	schema: JsonValue,
	missing_ref: string,
	seen = new WeakMap<object, JsonValue>(),
): JsonValue {
	if (Array.isArray(schema)) {
		const copy = schema.map((entry) =>
			close_reference(entry, missing_ref, seen),
		);

		seen.set(schema, copy);

		return copy;
	}

	if (!is_json_object(schema)) return schema;

	const cached = seen.get(schema);

	if (cached !== undefined) return cached;

	if (schema.$ref === missing_ref) {
		seen.set(schema, false);

		return false;
	}

	const copy: JsonObject = {};

	seen.set(schema, copy);

	for (const [key, member] of Object.entries(schema)) {
		copy[key] = data_keywords.has(key)
			? member
			: close_reference(member, missing_ref, seen);
	}

	return copy;
}

/**
 * The schema as the validator reads it: a copy with the declared dialect
 * dropped, since this package always validates with the same rules.
 */
function prepare_schema(parameters: Tool['parameters']): JsonValue {
	// SAFETY: a tool's parameters are the JSON schema document its author wrote.
	const schema = parameters as JsonValue;

	if (!is_json_object(schema)) return schema;

	const prepared: JsonObject = {};

	for (const [key, value] of Object.entries(schema)) {
		if (key === '$schema') continue;

		prepared[key] = value;
	}

	return prepared;
}

/** A schema document as ajv reads it; anything else cannot be compiled. */
function as_any_schema(schema: JsonValue): AnySchema {
	if (schema === true || schema === false) return schema;

	if (is_json_object(schema)) return schema;

	throw new Error(
		'A tool schema must be a JSON object or a boolean.',
	);
}

/** How many dangling references one schema may be repaired for. */
const max_reference_repairs = 20;

/**
 * Compile `schema`, closing each reference ajv cannot resolve as `false`: a
 * tool whose schema has a dangling definition (an MCP server's schema, for
 * example) then rejects only values at that place instead of failing every
 * call of it.
 */
function compile_schema(schema: JsonValue): ValidateFunction {
	let candidate = schema;

	for (let repairs = 0; repairs <= max_reference_repairs; repairs++) {
		try {
			return ajv().compile(as_any_schema(candidate));
		} catch (error) {
			if (!(error instanceof MissingRefError)) throw error;

			const closed = close_reference(candidate, error.missingRef);

			if (closed === undefined) throw error;

			candidate = closed;
		}
	}

	throw new Error(
		'The tool schema has too many unresolved references.',
	);
}

function compiled_schema_for(
	parameters: Tool['parameters'],
): CompiledSchema {
	const cached = compiled_schemas.get(parameters);

	if (cached) return cached;

	const schema = prepare_schema(parameters);

	const compiled: CompiledSchema = {
		validate: compile_schema(schema),
		schema,
	};

	compiled_schemas.set(parameters, compiled);

	return compiled;
}

/**
 * Whether `schema` rules out `null` on its own. Unknown structure allows it, so
 * a `null` is only dropped where the schema clearly does not accept one.
 */
function rejects_null(schema: JsonValue): boolean {
	if (schema === false) return true;

	if (!is_json_object(schema)) return false;

	// A reference is resolved by the validator, not here.
	if ('$ref' in schema) return false;

	if (schema.nullable === true) return false;

	const declared = schema.type;

	if (declared === 'null') return false;

	if (Array.isArray(declared) && declared.includes('null'))
		return false;

	if (schema.const === null) return false;

	if (Array.isArray(schema.enum) && schema.enum.includes(null)) {
		return false;
	}

	for (const key of ['anyOf', 'oneOf']) {
		const branches = schema[key];

		if (Array.isArray(branches)) {
			return branches.every((branch) => rejects_null(branch));
		}
	}

	// Nothing here accepts null: it is rejected when the schema names a type, a
	// single value or a list of values, and allowed while it names none.
	return (
		'type' in schema ||
		Array.isArray(schema.enum) ||
		'const' in schema
	);
}

// The wire schema for strict OpenAI tools requires every property. Preserve
// optionality with null; drop_optional_nulls reverses this before dispatch.
function strict_schema(
	schema: JsonValue,
	status: { open_dictionary: boolean },
): JsonValue {
	if (!is_json_object(schema)) return schema;

	if (
		schema.additionalProperties === true ||
		is_json_object(schema.additionalProperties)
	) {
		status.open_dictionary = true;

		return schema;
	}

	const convert = (value: JsonValue) => strict_schema(value, status);
	const out = { ...schema };

	for (const key of ['items', 'additionalItems']) {
		if (key in schema) out[key] = convert(schema[key]);
	}

	for (const key of ['anyOf', 'oneOf', 'allOf', 'prefixItems']) {
		const members = schema[key];

		if (Array.isArray(members)) out[key] = members.map(convert);
	}

	for (const key of ['$defs', 'definitions']) {
		const definitions = schema[key];

		if (is_json_object(definitions)) {
			out[key] = Object.fromEntries(
				Object.entries(definitions).map(([name, value]) => [
					name,
					convert(value),
				]),
			);
		}
	}

	if (schema.type === 'object' || is_json_object(schema.properties)) {
		const properties = is_json_object(schema.properties)
			? schema.properties
			: {};

		const required = new Set(
			Array.isArray(schema.required) ? schema.required : [],
		);

		out.properties = Object.fromEntries(
			Object.entries(properties).map(([name, value]) => {
				const member = convert(value);

				return [
					name,
					required.has(name) || !rejects_null(value)
						? member
						: { anyOf: [member, { type: 'null' }] },
				];
			}),
		);
		out.required = Object.keys(properties);
		out.additionalProperties = false;
	}

	return out;
}

// Remember only declarations rewritten for this request. Built-ins with their
// own validators need the same null reversal as validate_tool_arguments.
export function openai_tool_schemas(supports_strict: boolean) {
	const rewritten = new Map<string, JsonObject>();

	function declare(tool: Tool) {
		const { name, parameters, constrainedSampling } = tool;
		rewritten.delete(name);

		if (!supports_strict) return { parameters };

		if (
			!constrainedSampling ||
			constrainedSampling.type !== 'json_schema'
		)
			return { parameters, strict: false };

		const status = { open_dictionary: false };
		const converted = strict_schema(parameters, status);

		// Closing a dictionary would forbid the very keys the tool needs.
		if (status.open_dictionary)
			return {
				parameters,
				strict: constrainedSampling.strict === 'require',
			};

		rewritten.set(name, parameters);

		return { parameters: converted, strict: true };
	}

	function restore(call: ToolCall) {
		const schema = rewritten.get(call.name);

		if (schema) drop_optional_nulls(call.arguments, schema);
	}

	return { declare, restore };
}

/**
 * Drop `null` from optional members whose schema rules it out, as if the model
 * had omitted them: a tool that declares an optional member means "not given"
 * when the model sends `null`.
 */
function drop_optional_nulls(
	value: JsonValue,
	schema: JsonValue,
): void {
	if (!is_json_object(schema)) return;

	if (Array.isArray(value)) {
		const item_schemas = schema.prefixItems ?? schema.items;

		value.forEach((item, index) => {
			const item_schema = Array.isArray(item_schemas)
				? item_schemas[index]
				: item_schemas;

			drop_optional_nulls(item, item_schema);
		});

		return;
	}

	if (!is_json_object(value)) return;

	const properties = schema.properties;

	if (!is_json_object(properties)) return;

	const required = Array.isArray(schema.required)
		? schema.required
		: [];

	for (const key of Object.keys(value)) {
		if (!(key in properties)) continue;

		const member_schema = properties[key];

		if (value[key] === null) {
			if (!required.includes(key) && rejects_null(member_schema)) {
				delete value[key];
			}

			continue;
		}

		drop_optional_nulls(value[key], member_schema);
	}
}

/**
 * The path a failure points at. A missing member is named itself, as a model
 * reads it in a "missing" complaint rather than as its parent object.
 */
function failure_path(error: ErrorObject): string {
	const missing = error.params.missingProperty;

	if (error.keyword === 'required' && missing !== undefined) {
		const segment = String(missing)
			.replaceAll('~', '~0')
			.replaceAll('/', '~1');

		return `${error.instancePath}/${segment}`;
	}

	return error.instancePath;
}

/** A JSON Pointer as the dotted path a model reads: `/edits/0/oldText`. */
function format_validation_path(pointer: string): string {
	if (pointer === '') return 'root';

	return pointer
		.slice(1)
		.split('/')
		.map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'))
		.join('.');
}

/**
 * A tool call's arguments checked against the tool's JSON schema, coerced
 * towards it first: numeric strings become numbers, one value becomes a
 * one-item array, and a `null` in an optional member the schema rules out is
 * dropped. The original arguments are never changed; the tool gets the checked
 * copy.
 *
 * @throws when the model's argument text was already invalid, or the arguments
 * do not fit the schema. The message names the tool, every failing path and the
 * arguments received, so a model can repair the call.
 */
// The host assigns these to its own argument types, which the schema decides.
export function validate_tool_arguments(
	tool: Tool,
	tool_call: ToolCall,
): any {
	if (tool_call.argumentsError) {
		throw new Error(
			`Invalid arguments for tool "${tool_call.name}": ${tool_call.argumentsError}`,
		);
	}

	const { validate, schema } = compiled_schema_for(tool.parameters);
	const arguments_copy = structuredClone(tool_call.arguments);

	drop_optional_nulls(arguments_copy, schema);

	if (validate(arguments_copy)) return arguments_copy;

	const errors = (validate.errors ?? [])
		.map(
			(error) =>
				`  - ${format_validation_path(failure_path(error))}: ${error.message ?? 'invalid'}`,
		)
		.join('\n');

	throw new Error(
		`Validation failed for tool "${tool_call.name}":\n${errors}\n\nReceived arguments:\n${JSON.stringify(tool_call.arguments, null, 2)}`,
	);
}
