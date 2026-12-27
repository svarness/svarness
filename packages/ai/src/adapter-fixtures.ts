import assert from 'node:assert/strict';
import type {
	AssistantMessage,
	AssistantMessageEvent,
	Context,
	Emit,
	FetchFunction,
	JsonObject,
	Model,
	SimpleStreamOptions,
} from './types.ts';

export interface CapturedRequest {
	url: string;
	headers: Headers;
	body: JsonObject;
}

type Frames =
	| string[]
	| ((body: JsonObject) => Response | Promise<Response>);

export async function capture_request(
	input: string | URL | Request,
	init: RequestInit | undefined,
	captured: CapturedRequest[],
): Promise<JsonObject> {
	const body: JsonObject = await new Response(
		init?.body ?? '{}',
	).json();

	captured.push({
		url: input instanceof Request ? input.url : String(input),
		headers: new Headers(init?.headers),
		body,
	});

	return body;
}

/** Split bytes rather than characters so a chunk can end inside a UTF-8 sequence. */
export function sse_response(text: string, split?: number): Response {
	const headers = { 'content-type': 'text/event-stream' };

	if (!split) return new Response(text, { headers });

	const bytes = new TextEncoder().encode(text);
	const size = Math.max(1, split);

	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (let i = 0; i < bytes.length; i += size)
				controller.enqueue(bytes.subarray(i, i + size));
			controller.close();
		},
	});

	return new Response(body, { headers });
}

export function fake_client(frames: Frames, split?: number) {
	const requests: CapturedRequest[] = [];

	const fetch_function: FetchFunction = async (url, init) => {
		const body = await capture_request(url, init, requests);

		if (!Array.isArray(frames)) return frames(body);

		return sse_response(frames.join(''), split);
	};

	return { requests, fetch_function };
}

export function adapter_runner(
	adapter: (
		model: Model,
		context: Context,
		options: SimpleStreamOptions,
		emit: Emit,
	) => Promise<AssistantMessage>,
	base_model: Model,
	api_key: string,
) {
	return async (
		context: Context,
		frames: Frames,
		options: SimpleStreamOptions & { model?: Model } = {},
	) => {
		const { model = base_model, ...rest } = options;
		const client = fake_client(frames);
		const events: AssistantMessageEvent[] = [];

		const reply = await adapter(
			model,
			context,
			{ apiKey: api_key, fetch: client.fetch_function, ...rest },
			(event) => events.push(event),
		);

		return { reply, events, requests: client.requests };
	};
}

export function assert_city_calls(reply: AssistantMessage) {
	assert.deepEqual(reply.content, [
		{
			type: 'toolCall',
			id: 'call_a',
			name: 'lookup',
			arguments: { city: 'Oslo' },
		},
		{
			type: 'toolCall',
			id: 'call_b',
			name: 'lookup',
			arguments: { city: '東京' },
		},
	]);
	assert.equal(reply.stopReason, 'toolUse');
}
