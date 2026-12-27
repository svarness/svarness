import assert from 'node:assert/strict';
import type { AssistantStream, Model } from './types.ts';

export function probe_model(overrides: Partial<Model> = {}): Model {
	return {
		id: 'probe-model',
		name: 'Probe Model',
		api: 'probe',
		provider: 'probe',
		baseUrl: 'https://example.invalid',
		input: ['text'],
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
		reasoning: false,
		contextWindow: 1000,
		maxTokens: 100,
		...overrides,
	};
}

export async function assert_text_stream(stream: AssistantStream) {
	const seen: string[] = [];

	for await (const event of stream) seen.push(event.type);

	assert.deepEqual(seen, [
		'start',
		'text_start',
		'text_delta',
		'text_end',
		'done',
	]);
	assert.equal((await stream.result()).stopReason, 'stop');
}
