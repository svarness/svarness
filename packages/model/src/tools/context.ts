import type { ToolCall } from '@svarness/ai';
import {
	max_output_chars,
	type Classify,
	type ContextStore,
	type JsonObject,
	type JsonValue,
} from '@svarness/domain';
import * as v from 'valibot';
import { define_tool } from './definition.ts';
import { invalid_args, tool_result } from './result.ts';

const id_limit = 128;
const query_limit = 1024;
const search_results = 8;

const chunk_index = v.optional(
	v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
);

// What a script gets from context_search: the hits as data, not as the
// text the model reads.
export const context_search_schema: JsonObject = {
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
};

export const context_tools = [
	define_tool(
		'context_search',
		'Search tool output stored as context sources in this session. Returns matching chunks with source id, chunk number, title and a snippet.',
		{
			query: {
				type: 'string',
				description: `Words to search for, at most ${query_limit} characters.`,
			},
		},
		['query'],
	),
	define_tool(
		'context_get',
		'Read chunks of a stored context source by id. Chunks are numbered from 0; from and to are inclusive and optional.',
		{
			id: { type: 'string', description: 'Context source id.' },
			from: {
				type: 'integer',
				description: 'First chunk, from 0.',
			},
			to: {
				type: 'integer',
				description: 'Last chunk, inclusive.',
			},
		},
		['id'],
	),
];

export async function run_context(
	call: ToolCall,
	context: ContextStore,
	input: {
		full_text?: boolean;
		capture?: (data: JsonValue) => void;
		classify?: Classify;
		signal?: AbortSignal;
	} = {},
	on_tool?: (name: string) => void,
) {
	const { full_text, capture, classify, signal } = input;
	const args = call.arguments;

	if (call.argumentsError !== undefined || !args)
		return invalid_args(call);
	const keys = Object.keys(args);

	try {
		if (call.name === 'context_search') {
			const query = args.query;

			if (
				keys.length !== 1 ||
				typeof query !== 'string' ||
				!query.trim() ||
				query.length > query_limit ||
				query.includes('\0')
			)
				return invalid_args(
					call,
					'expected one non-empty, bounded query string',
				);
			on_tool?.(call.name);

			const hits = await rank_hits(
				query,
				context.search(query, search_results),
				classify,
				signal,
			);
			signal?.throwIfAborted();

			// Every hit keeps its source id and chunk ordinal, so a script
			// can go straight back to context_get.
			capture?.(
				hits.map(({ id, ordinal, title, snippet }) => ({
					id,
					ordinal,
					title,
					snippet,
				})),
			);

			return tool_result(call, search_output(hits));
		}

		const { id, from, to } = args;

		if (
			!keys.every((k) => k === 'id' || k === 'from' || k === 'to') ||
			typeof id !== 'string' ||
			!id.trim() ||
			id.length > id_limit ||
			id.includes('\0') ||
			!v.is(chunk_index, from) ||
			!v.is(chunk_index, to)
		)
			return invalid_args(
				call,
				'expected id string and optional non-negative integers from and to',
			);
		on_tool?.(call.name);

		const chunks = context.get(id, from, to);

		// Scripts can filter the original text, even across chunk boundaries.
		return tool_result(
			call,
			full_text && chunks.length
				? chunks.map((chunk) => chunk.content).join('')
				: chunk_output(chunks),
		);
	} catch {
		signal?.throwIfAborted();
		return tool_result(call, `${call.name} failed.`, true);
	}
}

async function rank_hits(
	query: string,
	hits: ReturnType<ContextStore['search']>,
	classify?: Classify,
	signal?: AbortSignal,
) {
	if (!classify || hits.length < 2 || signal?.aborted) return hits;

	const questions: Parameters<Classify>[0]['questions'] = {};

	for (const index of hits.keys())
		questions[`hit_${index}`] = {
			type: 'bool',
			instructions: `Does the result in hits[${index}] directly answer the query or provide specific evidence for it?`,
			criteria: {
				true: 'The hit specifically matches the query, including paraphrases.',
				false: 'The hit is unrelated or only overlaps in topic.',
			},
		};

	let answers;

	try {
		answers = await classify({
			state: {
				query,
				hits: hits.map(({ title, snippet }) => ({ title, snippet })),
			},
			questions,
			signal,
		});
	} catch {
		return hits;
	}

	if (!answers) return hits;
	const ranked = [];

	for (const [index, hit] of hits.entries()) {
		const answer = answers[`hit_${index}`];

		if (
			answer?.type !== 'bool' ||
			!Number.isFinite(answer.probability) ||
			answer.probability < 0 ||
			answer.probability > 1
		)
			return hits;
		ranked.push({ hit, probability: answer.probability });
	}

	return ranked
		.sort((a, b) => b.probability - a.probability)
		.map(({ hit }) => hit);
}

function search_output(hits: ReturnType<ContextStore['search']>) {
	if (!hits.length) return 'No matches.';

	const lines = hits.map(
		(h) =>
			`${h.id} chunk ${h.ordinal} (${h.title}): ${h.snippet.replace(/\s+/g, ' ')}`,
	);

	const out: string[] = [];
	let used = 0;

	for (const line of lines) {
		if (used + line.length + 1 > max_output_chars) break;
		out.push(line);
		used += line.length + 1;
	}

	return out.join('\n');
}

function chunk_output(chunks: ReturnType<ContextStore['get']>) {
	if (!chunks.length) return 'No such source or chunks.';

	const limit = max_output_chars - 200;
	let used = 0;
	const shown: string[] = [];

	for (const chunk of chunks) {
		const block = `--- chunk ${chunk.ordinal}: ${chunk.title}\n${chunk.content}\n`;

		if (used + block.length > limit) {
			if (shown.length) break;
			shown.push(block.slice(0, limit));
			break;
		}

		shown.push(block);
		used += block.length;
	}

	const remaining = chunks.length - shown.length;

	if (remaining > 0)
		shown.push(
			`[${remaining} more chunks remain; continue with from=${chunks[shown.length].ordinal}]`,
		);

	return shown.join('');
}
