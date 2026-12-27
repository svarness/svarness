import type { ToolCall } from '@svarness/ai';
import type { ContextStore, JsonValue } from '@svarness/domain';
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

function text(c: ToolCall, context: ContextStore, full_text = false) {
	const result = run_context(c, context, undefined, full_text);
	const [block] = result.content;

	return block.type === 'text' ? block.text : '';
}

test('a script gets the hits as data and the model gets the same text', () => {
	const seen: JsonValue[] = [];
	const search = call('context_search', { query: 'it' });
	const context = store();

	const captured = run_context(
		search,
		context,
		undefined,
		true,
		(data) => seen.push(data),
	);

	expect(seen).toEqual([
		[
			{
				id: 'src1',
				ordinal: 3,
				title: 'Usage',
				snippet: 'run  it\nnow',
			},
		],
	]);
	expect(captured.content).toEqual([
		{ type: 'text', text: 'src1 chunk 3 (Usage): run it now' },
	]);
	expect(text(search, context)).toBe(
		'src1 chunk 3 (Usage): run it now',
	);
});

test('hits reach a script as plain data for the declared schema', () => {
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

	run_context(
		call('context_search', { query: 'it' }),
		store({ search: () => [stored] }),
		undefined,
		true,
		(data) => seen.push(data),
	);

	stored.title = 'changed';

	expect(seen).toEqual([
		[
			{
				id: 'src1',
				ordinal: 3,
				title: 'Usage',
				snippet: 'run  it\nnow',
			},
		],
	]);
});

test('no matches are an empty array for a script and text for the model', () => {
	const seen: JsonValue[] = [];
	const search = call('context_search', { query: 'absent' });
	const context = store({ search: () => [] });

	expect(text(search, context, true)).toBe('No matches.');

	run_context(search, context, undefined, true, (data) =>
		seen.push(data),
	);

	expect(seen).toEqual([[]]);
});

test('context_get keeps every chunk as text and labels chunks for the model', () => {
	const get = call('context_get', { id: 'src1' });
	const context = store();

	expect(text(get, context, true)).toBe('alpha\nbeta\ngamma\n');
	expect(text(get, context)).toBe(
		'--- chunk 0: T0\nalpha\nbeta\n\n--- chunk 1: T1\ngamma\n\n',
	);
});

test('a script gets no chunk labels and no trailing text for a missing source', () => {
	const get = call('context_get', { id: 'missing' });
	const context = store({ get: () => [] });

	expect(text(get, context, true)).toBe('No such source or chunks.');
	expect(text(get, context)).toBe('No such source or chunks.');
});

test('capture stays out of invalid arguments and store failures', () => {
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
	])
		run_context(c, failing, undefined, true, (data) =>
			seen.push(data),
		);

	run_context(
		call('context_search', { query: 'it' }),
		failing,
		undefined,
		true,
		(data) => seen.push(data),
	);

	expect(seen).toEqual([]);
});

test('a search that throws fails without leaking hits', () => {
	const result = run_context(
		call('context_search', { query: 'it' }),
		store({
			search: () => {
				throw new Error('boom');
			},
		}),
	);

	expect(result.isError).toBe(true);
});
