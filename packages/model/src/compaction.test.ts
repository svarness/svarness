import { type Context, type SimpleStreamOptions } from '@svarness/ai';
import {
	scripted_assistant_message,
	scripted_text,
	scripted_thinking,
	scripted_tool_call,
} from '@svarness/ai/testing';
import type { ChatMessage, RequestRecord } from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { compaction_plan } from './compaction.ts';
import { scripted_model } from './test/live-model.ts';

function turns(count: number, tokens = 1000): ChatMessage[] {
	return Array.from({ length: count }, (_, i): ChatMessage[] => [
		{ role: 'user', text: `question ${i} ` + 'q'.repeat(tokens * 2) },
		{
			role: 'assistant',
			text: `answer ${i} ` + 'a'.repeat(tokens * 2),
		},
	]).flat();
}

const on = { enabled: true };

test('not due while more than the reserve is left, unless forced', () => {
	const messages = turns(30);
	const plan = { messages, settings: on, window: 200_000 };

	expect(
		compaction_plan({ ...plan, used: 100_000, force: false }),
	).toBeUndefined();
	expect(
		compaction_plan({ ...plan, used: 190_000, force: false }),
	).toBeDefined();
	expect(
		compaction_plan({ ...plan, used: 100_000, force: true }),
	).toBeDefined();
	expect(
		compaction_plan({
			...plan,
			settings: { enabled: false },
			used: 199_000,
			force: false,
		}),
	).toBeUndefined();
});

test('the default reserve is strict and the recent budget counts whole messages', () => {
	const messages: ChatMessage[] = [
		{ role: 'user', text: 'old' },
		{ role: 'assistant', text: 'reply' },
		{ role: 'user', text: 'keep' },
		{ role: 'assistant', text: 'a'.repeat(19_999 * 4) },
	];

	const input = {
		messages,
		settings: on,
		force: false,
		window: 100_000,
	};

	expect(compaction_plan({ ...input, used: 83_616 })).toBeUndefined();
	expect(compaction_plan({ ...input, used: 83_617 })).toEqual({
		from: 0,
		at: 2,
		tokens_before: 83_617,
		tokens_removed: 3,
	});
	expect(
		compaction_plan({
			...input,
			used: 83_617,
			settings: { ...on, reserve_tokens: 100 },
		}),
	).toBeUndefined();
});

test('the cut is at a user message and keeps about the recent tokens', () => {
	const messages = turns(30);

	const plan = compaction_plan({
		messages,
		settings: { enabled: true, keep_recent_tokens: 5000 },
		force: true,
	})!;

	expect(messages[plan.at].role).toBe('user');
	expect(messages.length - plan.at).toBeGreaterThanOrEqual(8);
	expect(messages.length - plan.at).toBeLessThanOrEqual(12);
	expect(plan.from).toBe(0);
	expect(plan.tokens_removed).toBeLessThan(plan.tokens_before);
});

test('one huge turn is kept whole, so nothing older is cut out of it', () => {
	const messages: ChatMessage[] = [
		{ role: 'user', text: 'small' },
		{ role: 'assistant', text: 'ok' },
		{ role: 'user', text: 'big' },
		{ role: 'assistant', text: 'x'.repeat(200_000) },
	];

	const plan = compaction_plan({
		messages,
		settings: on,
		force: true,
	})!;

	expect(plan.at).toBe(2);
});

test('nothing to compact when the kept turns reach back to the start', () => {
	expect(
		compaction_plan({
			messages: turns(2),
			settings: on,
			force: true,
		}),
	).toBeUndefined();
});

test('a later compaction starts at the last one and counts its summary', () => {
	const messages = turns(30);

	messages[20] = {
		...messages[20],
		compaction: {
			summary: 's'.repeat(4000),
			turns: 10,
			tokens_before: 0,
			tokens_after: 0,
			created_at: 0,
			files: [],
			skills: [],
			widgets: [],
		},
	};

	const plan = compaction_plan({
		messages,
		settings: { enabled: true, keep_recent_tokens: 5000 },
		force: true,
	})!;

	expect(plan).toEqual({
		from: 20,
		at: 50,
		tokens_before: 21_120,
		tokens_removed: 16_090,
	});
});

function with_tool(): ChatMessage[] {
	const call = scripted_tool_call('read', { path: 'a' });

	const round = scripted_assistant_message(
		[scripted_thinking('secret'), scripted_text('Reading'), call],
		{ stopReason: 'toolUse' },
	);

	const result = {
		role: 'toolResult',
		toolCallId: call.id,
		toolName: call.name,
		content: [scripted_text('a'.repeat(1999) + '🌍tail')],
	};

	return [
		{ role: 'user', text: 'go' },
		{
			role: 'assistant',
			text: '',
			tool_context: { text_end: 0, messages: [round, result] },
		},
		{ role: 'user', text: 'next' },
	];
}

test('a budget inside a trailing tool result advances to the next turn, never the result', () => {
	const input = {
		messages: with_tool(),
		settings: { ...on, keep_recent_tokens: 2 },
		force: true,
	};

	expect(compaction_plan(input)).toEqual({
		from: 0,
		at: 2,
		tokens_before: 512,
		tokens_removed: 511,
	});
});

test('a long turn is cut before a tool round and keeps its request', () => {
	const messages = with_tool();
	const { tool_context } = messages[1];
	const rounds = tool_context!.messages;
	tool_context!.messages = [...rounds, ...rounds, ...rounds];

	const input = {
		messages: messages.slice(0, 2),
		settings: { ...on, keep_recent_tokens: 600 },
		force: true,
	};

	expect(compaction_plan(input)).toEqual({
		from: 0,
		at: 0,
		split: 4,
		tokens_before: 1531,
		tokens_removed: 1020,
	});
	input.settings.keep_recent_tokens = 20_000;
	expect(compaction_plan(input)).toBeUndefined();
});

test('the summary comes from the chosen model and its request is reported', async () => {
	const sent: Context[] = [];
	let options: SimpleStreamOptions | undefined;

	const model = await scripted_model([
		(context, request) => {
			sent.push(context);
			options = request;

			return scripted_assistant_message(
				'## Goal\nFix the slow query.',
			);
		},
	]);

	const records: RequestRecord[] = [];

	const result = await model.summarize!({
		messages: [...turns(2, 10), ...with_tool()],
		previous: 'Earlier: indexes.',
		focus: 'the query',
		signal: new AbortController().signal,
		record: (r) => records.push(r),
	});

	expect(result.summary).toBe('## Goal\nFix the slow query.');
	expect(result.tokens).toBe(7);
	expect(options?.cacheRetention).toBe('none');
	expect(options?.sessionId).toBeTruthy();
	expect(options?.reasoning).toBeUndefined();
	expect(records[0].input_tokens).toBeGreaterThan(0);
	expect(records).toHaveLength(1);
	expect(records[0]).toMatchObject({
		provider: 'fake',
		model: 'plain',
	});
	expect(records[0].error).toBeUndefined();

	const prompt = JSON.stringify(sent[0].messages);

	expect(prompt).toContain('question 0');
	expect(prompt).toContain('Earlier: indexes.');
	expect(prompt).toContain('Additional focus: the query');
	expect(prompt).toContain('[Assistant]: Reading');
	expect(prompt).toContain('read(path=\\"a\\")');
	expect(prompt).toContain('[... 5 more characters truncated]');
	expect(prompt).not.toMatch(/secret|\btail\b|🌍|\\ud83c/);
});

test('failed, incomplete and tool-calling summaries report a single failure without provider detail', async () => {
	const model = await scripted_model([
		scripted_assistant_message('', {
			stopReason: 'error',
			errorMessage: 'private',
		}),
		scripted_assistant_message('unfinished', {
			stopReason: 'length',
		}),
		scripted_assistant_message([
			scripted_text('partial'),
			scripted_tool_call('read', {}),
		]),
	]);

	const records: RequestRecord[] = [];

	for (let i = 1; i <= 3; i++) {
		const result = model.summarize!({
			messages: turns(1),
			signal: new AbortController().signal,
			record: (r) => records.push(r),
		});

		await expect(result).rejects.toThrow(
			'The summary request failed.',
		);
		await expect(result).rejects.not.toThrow('private');
		expect(records).toHaveLength(i);
		expect(records.at(-1)?.error).toBe('Request failed.');
	}
});

test('an empty summary still records usage; an interrupted one records a stop', async () => {
	const controller = new AbortController();

	const model = await scripted_model([
		scripted_assistant_message('   '),
		() => {
			controller.abort();

			return scripted_assistant_message('partial');
		},
	]);

	const records: RequestRecord[] = [];

	const input = {
		messages: turns(1),
		signal: controller.signal,
		record: (r: RequestRecord) => records.push(r),
	};

	await expect(model.summarize!(input)).rejects.toThrow(
		'empty summary',
	);
	expect(records[0].input_tokens).toBeGreaterThan(0);
	await expect(model.summarize!(input)).rejects.toMatchObject({
		name: 'AbortError',
	});
	expect(records[1].error).toBe('Request stopped.');
	await expect(model.summarize!(input)).rejects.toMatchObject({
		name: 'AbortError',
	});
	expect(records).toHaveLength(2);
});
