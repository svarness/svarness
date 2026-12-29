import type { RecallHit, RecallPort } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';
import { recall_line, run_recall } from './recall.ts';

const call = (query: string | number) =>
	tool_call('c1', 'search_sessions', { query });

const text = (r: ReturnType<typeof run_recall>) =>
	r.content[0].type === 'text' ? r.content[0].text : '';

const hit: RecallHit = {
	session_id: 's1',
	title: 'Fix the build',
	updated: Date.UTC(2026, 10, 3),
	turn: 1,
	role: 'assistant',
	excerpt: 'use «join» instead\nof concatenation',
};

test('a hit reads as title, date, turn, who wrote it and the excerpt', () => {
	expect(recall_line(hit)).toBe(
		'Fix the build · 2026-11-03 · turn 2 · assistant: use «join» instead of concatenation',
	);
});

test('a hit in an agent session names the agent', () => {
	expect(recall_line({ ...hit, agent: 'reviewer' })).toBe(
		'Fix the build (agent reviewer) · 2026-11-03 · turn 2 · assistant: use «join» instead of concatenation',
	);
});

test('runs the search and lists its hits, or says there were none', () => {
	const seen: [string, number][] = [];

	const port: RecallPort = {
		search: (query, limit) => {
			seen.push([query, limit]);

			return query === 'join' ? [hit, hit] : [];
		},
	};

	const started: string[] = [];

	const found = run_recall(call('join'), port, (n) =>
		started.push(n),
	);

	expect(found.isError).toBe(false);
	expect(text(found).split('\n')).toHaveLength(2);
	expect(started).toEqual(['search_sessions']);
	expect(seen).toEqual([['join', 8]]);
	expect(text(run_recall(call('nothing'), port))).toBe(
		'No matches in earlier sessions.',
	);
});

test('bad arguments and a failing store are errors, not searches', () => {
	let searched = 0;

	const port: RecallPort = {
		search: () => {
			searched++;
			throw new Error('disk path /secret');
		},
	};

	for (const query of ['', '  ', 7, 'x'.repeat(257), 'a\0b'])
		expect(run_recall(call(query), port).isError).toBe(true);
	expect(searched).toBe(0);

	const failed = run_recall(call('ok'), port);
	expect(failed.isError).toBe(true);
	expect(text(failed)).not.toContain('secret');
});

test('earlier sessions are searchable only with a recall port', async () => {
	const ask = async (recall?: RecallPort) => {
		const { requests } = await tool_reply('Done.', { recall });

		return requests[0];
	};

	const without = await ask();
	expect(without.tools).toBeUndefined();
	const withit = await ask({ search: () => [] });
	expect(withit.tools?.map((t) => t.name)).toEqual([
		'search_sessions',
	]);
	expect(withit.systemPrompt).toBe(without.systemPrompt);
});
