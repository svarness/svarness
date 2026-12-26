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

export function fake_client(frames: Frames) {
	const requests: CapturedRequest[] = [];

	const fetch_function: FetchFunction = async (url, init) => {
		const body: JsonObject = await new Response(
			init?.body ?? '{}',
		).json();

		requests.push({
			url: url instanceof Request ? url.url : String(url),
			headers: new Headers(init?.headers),
			body,
		});

		if (!Array.isArray(frames)) return frames(body);

		return new Response(frames.join(''), {
			headers: { 'content-type': 'text/event-stream' },
		});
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
