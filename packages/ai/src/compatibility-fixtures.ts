import type { JsonObject } from './types.ts';
import { is_string } from './wire-values.ts';

export const fixture_text = 'OK';

/** Prompt and reply tokens every fixture reports. */
export const fixture_usage = { input: 11, output: 3, total: 14 };

/** Pi Messages bills its own requests, so the matrix pins that passthrough. */
export const reported_cost = {
	input: 0.001,
	output: 0.002,
	cacheRead: 0,
	cacheWrite: 0,
	total: 0.003,
};

const id = 'fixture-id';

/** One server-sent event frame per payload; a string is a bare data line. */
function sse(frames: (JsonObject | string)[]): string {
	return frames
		.map(
			(frame) =>
				`data: ${is_string(frame) ? frame : JSON.stringify(frame)}\n\n`,
		)
		.join('');
}

const usage = {
	input: fixture_usage.input,
	output: fixture_usage.output,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: fixture_usage.total,
};

const anthropic = sse([
	{
		type: 'message_start',
		message: { usage: { input_tokens: fixture_usage.input } },
	},
	{
		type: 'content_block_start',
		index: 0,
		content_block: { type: 'text', text: '' },
	},
	{
		type: 'content_block_delta',
		index: 0,
		delta: { type: 'text_delta', text: fixture_text },
	},
	{
		type: 'content_block_stop',
		index: 0,
	},
	{
		type: 'message_delta',
		delta: { stop_reason: 'end_turn' },
		usage: { output_tokens: fixture_usage.output },
	},
	{ type: 'message_stop' },
]);

/** OpenAI Chat Completions chunks, which Mistral Conversations also sends. */
const completions = sse([
	{
		id,
		object: 'chat.completion.chunk',
		choices: [
			{
				index: 0,
				delta: { role: 'assistant', content: fixture_text },
			},
		],
	},
	{
		id,
		object: 'chat.completion.chunk',
		choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
		usage: {
			prompt_tokens: fixture_usage.input,
			completion_tokens: fixture_usage.output,
			total_tokens: fixture_usage.total,
		},
	},
	'[DONE]',
]);

/** Responses events, shared by OpenAI, Azure, Codex and the gateways. */
const item = { id, type: 'message', role: 'assistant', content: [] };

const responses = sse([
	{ type: 'response.created', response: { id } },
	{ type: 'response.output_item.added', output_index: 0, item },
	{
		type: 'response.output_text.delta',
		item_id: id,
		output_index: 0,
		content_index: 0,
		delta: fixture_text,
	},
	{
		type: 'response.output_item.done',
		output_index: 0,
		item: {
			...item,
			content: [{ type: 'output_text', text: fixture_text }],
		},
	},
	{
		type: 'response.completed',
		response: {
			id,
			status: 'completed',
			usage: {
				input_tokens: fixture_usage.input,
				output_tokens: fixture_usage.output,
				total_tokens: fixture_usage.total,
			},
		},
	},
	'[DONE]',
]);

/** One Gemini `streamGenerateContent` frame, for both Google apis. */
const google = sse([
	{
		candidates: [
			{
				finishReason: 'STOP',
				content: { parts: [{ text: fixture_text }] },
			},
		],
		usageMetadata: {
			promptTokenCount: fixture_usage.input,
			candidatesTokenCount: fixture_usage.output,
			totalTokenCount: fixture_usage.total,
		},
	},
]);

/** Pi Messages events, which carry their own type inside the payload. */
const pi_messages = sse([
	{ type: 'text_start', contentIndex: 0 },
	{ type: 'text_delta', contentIndex: 0, delta: fixture_text },
	{
		type: 'done',
		reason: 'stop',
		usage: { ...usage, cost: reported_cost },
	},
]);

/** Bedrock ConverseStream frames, which the test encodes as event-stream messages. */
export function bedrock_frames(): {
	type: string;
	payload: JsonObject;
}[] {
	return [
		{ type: 'messageStart', payload: { role: 'assistant' } },
		{
			type: 'contentBlockDelta',
			payload: {
				contentBlockIndex: 0,
				delta: { text: fixture_text },
			},
		},
		{ type: 'contentBlockStop', payload: { contentBlockIndex: 0 } },
		{ type: 'messageStop', payload: { stopReason: 'end_turn' } },
		{
			type: 'metadata',
			payload: {
				usage: {
					inputTokens: fixture_usage.input,
					outputTokens: fixture_usage.output,
					totalTokens: fixture_usage.total,
				},
			},
		},
	];
}

export interface ProtocolFixture {
	path: RegExp;
	headers: string[];
	budget: string[];
	thinking: string[];
	frames?: string;
}

const bearer = ['authorization', 'cf-aig-authorization'];

const response_api = {
	frames: responses,
	path: /\/responses$/,
	headers: bearer,
	budget: ['max_output_tokens'],
	thinking: ['reasoning'],
};

const gemini = {
	frames: google,
	path: /:streamGenerateContent\?alt=sse$/,
	headers: ['x-goog-api-key', 'authorization'],
	budget: ['generationConfig.maxOutputTokens'],
	thinking: ['generationConfig.thinkingConfig'],
};

export const protocols = new Map<string, ProtocolFixture>(
	Object.entries({
		'anthropic-messages': {
			frames: anthropic,
			path: /\/v1\/messages$/,
			headers: ['x-api-key', ...bearer],
			budget: ['max_tokens'],
			thinking: ['thinking'],
		},
		'openai-completions': {
			frames: completions,
			path: /\/chat\/completions$/,
			headers: bearer,
			budget: ['max_completion_tokens', 'max_tokens'],
			thinking: ['reasoning_effort', 'thinking', 'reasoning'],
		},
		'mistral-conversations': {
			frames: completions,
			path: /\/v1\/chat\/completions$/,
			headers: ['authorization'],
			budget: ['max_tokens'],
			thinking: ['reasoning_effort', 'reasoning'],
		},
		'openai-responses': response_api,
		'azure-openai-responses': {
			...response_api,
			path: /\/responses\?api-version=/,
			headers: ['api-key'],
		},
		'openai-codex-responses': {
			...response_api,
			path: /\/codex\/responses$/,
			headers: ['authorization'],
		},
		'google-generative-ai': gemini,
		'google-vertex': gemini,
		'pi-messages': {
			frames: pi_messages,
			path: /\/messages$/,
			headers: ['authorization'],
			budget: ['options.maxTokens'],
			thinking: ['options.reasoning'],
		},
		'bedrock-converse-stream': {
			path: /^\/model\/.+\/converse-stream$/,
			headers: ['authorization'],
			budget: ['inferenceConfig.maxTokens'],
			thinking: ['additionalModelRequestFields', 'reasoningConfig'],
		},
	}),
);
