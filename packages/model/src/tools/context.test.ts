import type { ToolCall } from '@svarness/ai';
import type {
	Classify,
	ContextStore,
	JsonValue,
} from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call } from '../test/tool-reply.ts';
import { context_search_schema, run_context } from './context.ts';

const hit = {
	id: 'src1',
	ordinal: 3,
	title: 'Usage',
	snippet: 'run  it\nnow',
};

const chunks = [
	{ ordinal: 0, title: 'T0', content: 'alpha\nbeta\n' },
	{ ordinal: 1, title: 'T1', content: 'gamma\n' },
];

const store = (over: Partial<ContextStore> = {}): ContextStore => ({
	capture: () => ({ id: 'src1', bytes: 0, lines: 0, chunks: 0 }),
	search: () => [hit],
	get: () => chunks,
	...over,
});

const call = (name: string, args: ToolCall['arguments']): ToolCall =>
	tool_call('c1', name, args);

async function text(
	c: ToolCall,
	context: ContextStore,
	full_text = false,
) {
	const result = await run_context(c, context, { full_text });
	const [block] = result.content;

	return block.type === 'text' ? block.text : '';
}

test('a script gets the hits as data and the model gets the same text', async () => {
	const seen: JsonValue[] = [];
	const search = call('context_search', { query: 'it' });
	const context = store();

	const captured = await run_context(search, context, {
		full_text: true,
		capture: (data) => seen.push(data),
	});

	expect(seen).toEqual([[hit]]);
	expect(captured.content).toEqual([
		{ type: 'text', text: 'src1 chunk 3 (Usage): run it now' },
	]);
	expect(await text(search, context)).toBe(
		'src1 chunk 3 (Usage): run it now',
	);
});

test('one classification ranks both text and script hits, keeping ties in local order', async () => {
	const query = 'run tests';
	const second = { ...hit, ordinal: 4, snippet: 'run the app' };
	const match = {
		...hit,
		ordinal: 5,
		snippet: 'execute the test suite',
	};
	const hits = [hit, second, match];
	const signal = new AbortController().signal;
	const seen: JsonValue[] = [];
	const requests: Parameters<Classify>[0][] = [];

	const result = await run_context(
		call('context_search', { query }),
		store({ search: () => hits }),
		{
			signal,
			capture: (data) => seen.push(data),
			async classify(request) {
				requests.push(request);
				return {
					hit_0: { type: 'bool', probability: 0.1 },
					hit_1: { type: 'bool', probability: 0.1 },
					hit_2: { type: 'bool', probability: 0.4 },
				};
			},
		},
	);

	expect(requests).toHaveLength(1);
	expect(requests[0].signal).toBe(signal);
	expect(requests[0].state).toEqual({
		query,
		hits: hits.map(({ title, snippet }) => ({ title, snippet })),
	});
	expect(Object.keys(requests[0].questions)).toHaveLength(
		hits.length,
	);
	expect(seen).toEqual([[match, hit, second]]);
	expect(result.content).toEqual([
		{
			type: 'text',
			text: 'src1 chunk 5 (Usage): execute the test suite\nsrc1 chunk 3 (Usage): run it now\nsrc1 chunk 4 (Usage): run the app',
		},
	]);
});

test('incomplete classification leaves local matches in order', async () => {
	const search = call('context_search', { query: 'run' });
	const context = store({
		search: () => [hit, { ...hit, ordinal: 4 }],
	});
	const result = await run_context(search, context, {
		async classify() {
			return { hit_1: { type: 'bool', probability: 1 } };
		},
	});

	expect(result.content).toEqual([
		{ type: 'text', text: await text(search, context) },
	]);
});

test('cancelling a search during classification does not return unfiltered hits', async () => {
	const stop = new AbortController();
	const search = run_context(
		call('context_search', { query: 'run' }),
		store({ search: () => [hit, { ...hit, ordinal: 4 }] }),
		{
			signal: stop.signal,
			async classify() {
				stop.abort();
				return undefined;
			},
		},
	);
	await expect(search).rejects.toBe(stop.signal.reason);
});

test('hits reach a script as plain data for the declared schema', async () => {
	expect(context_search_schema).toEqual({
		type: 'array',
		items: {
			type: 'object',
			properties: {
				id: { type: 'string' },
				ordinal: { type: 'integer' },
				title: { type: 'string' },
				snippet: { type: 'string' },
			},
			required: ['id', 'ordinal', 'title', 'snippet'],
			additionalProperties: false,
		},
	});

	const seen: JsonValue[] = [];
	const stored = { ...hit };

	await run_context(
		call('context_search', { query: 'it' }),
		store({ search: () => [stored] }),
		{ full_text: true, capture: (data) => seen.push(data) },
	);

	stored.title = 'changed';

	expect(seen).toEqual([[hit]]);
});

test('no matches are an empty array for a script and text for the model', async () => {
	const seen: JsonValue[] = [];
	const search = call('context_search', { query: 'absent' });
	const context = store({ search: () => [] });

	expect(await text(search, context, true)).toBe('No matches.');

	await run_context(search, context, {
		full_text: true,
		capture: (data) => seen.push(data),
	});

	expect(seen).toEqual([[]]);
});

test('context_get keeps every chunk as text and labels chunks for the model', async () => {
	const get = call('context_get', { id: 'src1' });
	const context = store();

	expect(await text(get, context, true)).toBe('alpha\nbeta\ngamma\n');
	expect(await text(get, context)).toBe(
		'--- chunk 0: T0\nalpha\nbeta\n\n--- chunk 1: T1\ngamma\n\n',
	);
});

test('a script gets no chunk labels and no trailing text for a missing source', async () => {
	const get = call('context_get', { id: 'missing' });
	const context = store({ get: () => [] });

	expect(await text(get, context, true)).toBe(
		'No such source or chunks.',
	);
	expect(await text(get, context)).toBe('No such source or chunks.');
});

test('capture stays out of invalid arguments and store failures', async () => {
	const seen: JsonValue[] = [];

	const failing = store({
		search: () => {
			throw new Error('boom');
		},
	});

	for (const c of [
		call('context_search', { query: ' ' }),
		call('context_search', { query: 'it', limit: 3 }),
		call('context_get', { id: 'src1', from: -1 }),
		call('context_search', { query: 'it' }),
	])
		await run_context(c, failing, {
			full_text: true,
			capture: (data) => seen.push(data),
		});

	expect(seen).toEqual([]);
});

test('a search that throws fails without leaking hits', async () => {
	const result = await run_context(
		call('context_search', { query: 'it' }),
		store({
			search: () => {
				throw new Error('boom');
			},
		}),
	);

	expect(result.isError).toBe(true);
});
