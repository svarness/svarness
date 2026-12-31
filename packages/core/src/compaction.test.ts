import type {
	ChatMessage,
	ChatModel,
	CompactionPlanInput,
	ReplyInput,
	SideRequest,
	SummarizeInput,
} from '@svarness/domain';
import { context_meter } from '@svarness/domain';
import { request_record, tick } from '@svarness/domain/testing';
import { expect, test } from 'vite-plus/test';
import { last_compaction } from './compaction.ts';
import { Conversation, sent_messages } from './index.ts';
import { memory_writer } from './test/memory-writer.ts';

const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));

async function idle(chat: Conversation) {
	for (let i = 0; i < 10; i++) await tick();

	if (chat.phase !== 'idle') throw new Error(`Still ${chat.phase}.`);
}

function model_with(used: number[]) {
	const inputs: ReplyInput[] = [];
	const summaries: SummarizeInput[] = [];
	const plans: CompactionPlanInput[] = [];
	let turn = 0;

	const model: ChatModel = {
		async reply(input) {
			inputs.push(input);
			input.on_event({ type: 'text', delta: `reply ${turn}` });

			if (turn === 0)
				await input.on_change?.({ path: 'notes.md', contents: 'hi' });
			input.on_event({
				type: 'request',
				...request_record({
					started_at: Date.now(),
					ended_at: Date.now(),
					input_tokens: used[turn++] ?? 100,
					output_tokens: 10,
					context_window: 1000,
				}),
			});
		},
		plan_compaction(input) {
			plans.push(input);

			const at = input.messages.findLastIndex(
				(m) => m.role === 'user',
			);

			const from = Math.max(0, last_compaction(input.messages));

			if (!input.force && !((input.used ?? 0) > 900))
				return undefined;

			if (at <= from) return undefined;

			return {
				from,
				at,
				tokens_before: input.used ?? 0,
				tokens_removed: 800,
			};
		},
		async summarize(input) {
			summaries.push(input);
			input.record?.(request_record({ input_tokens: 700 }));

			return { summary: 'They talked about notes.', tokens: 20 };
		},
	};

	return { model, inputs, summaries, plans };
}

async function three_turns(last = 950, enabled = true) {
	const fake = model_with([100, 200, last]);

	const chat = new Conversation({
		model: fake.model,
		writer: memory_writer().writer,
		compaction: () => ({ enabled }),
	});

	const side: SideRequest[] = [];
	chat.side.on_request((r) => side.push(r));

	for (const text of ['one', 'two', 'three']) {
		await chat.send(text);
		await idle(chat);
	}

	return { chat, side, ...fake };
}

test('compacts after a turn once the context is nearly full, recorded as a side request', async () => {
	const { chat, side, summaries } = await three_turns();

	const at = chat.messages.findIndex((m) => m.compaction);

	expect(at).toBe(4);
	expect(chat.messages[at].text).toBe('three');

	const compaction = plain(chat.messages[at].compaction!);

	expect(compaction).toMatchObject({
		summary: 'They talked about notes.',
		turns: 2,
		tokens_before: 950,
		tokens_after: 170,
		files: ['notes.md'],
	});
	expect(summaries[0].messages.map((m) => m.text)).toEqual([
		'one',
		expect.stringContaining('reply 0'),
		'two',
		'reply 1',
	]);
	expect(side.map((r) => r.kind)).toEqual(['compaction']);
	expect(context_meter(chat.messages)?.used).toBe(170);
	expect(chat.messages).toHaveLength(6);
});

test('not due, or turned off: nothing is compacted and nothing is asked', async () => {
	const below = await three_turns(300);

	expect(below.chat.messages.some((m) => m.compaction)).toBe(false);
	expect(below.summaries).toHaveLength(0);

	const off = await three_turns(950, false);

	expect(off.chat.messages.some((m) => m.compaction)).toBe(false);
	expect(off.plans).toHaveLength(0);
});

test('after compaction the model gets the summary, then the turns from the cut', async () => {
	const { chat, inputs } = await three_turns();

	await chat.send('four');
	await idle(chat);

	const sent = inputs.at(-1)!.messages;

	expect(sent.map((m) => m.role)).toEqual([
		'user',
		'user',
		'assistant',
		'user',
	]);
	expect(sent[0].text).toContain(
		'<summary>\nThey talked about notes.\n</summary>',
	);
	expect(sent[0].text).toContain(
		'Files edited in those turns: notes.md',
	);
	expect(sent[1].text).toBe('three');
	expect(sent[3].text).toBe('four');
});

test('/undo across a compaction tells the model beside the summary', async () => {
	const { chat } = await three_turns();

	expect((await chat.undo()).reverted).toBe(1);
	expect(sent_messages(chat.messages)[0].text).toContain(
		'Changes the user reverted since: notes.md',
	);
});

test('rewinding to the turn that carries the compaction drops it', async () => {
	const { chat } = await three_turns();

	await chat.rewind(2, { files: false });

	expect(chat.messages.some((m) => m.compaction)).toBe(false);
	expect(sent_messages(chat.messages)).toHaveLength(4);
});

test('a resumed session sends the same summary', async () => {
	const { chat } = await three_turns();
	const saved: ChatMessage[] = plain(chat.messages);
	const fresh = model_with([]);
	const resumed = new Conversation({ model: fresh.model });

	resumed.restore(saved);
	await resumed.send('four');

	expect(fresh.inputs[0].messages[0].text).toContain(
		'They talked about notes.',
	);
	expect(fresh.inputs[0].messages).toHaveLength(4);
});

test('/compact asks even when the context is not full, and says when there is nothing', async () => {
	const { chat, summaries } = await three_turns(300);

	expect(await chat.compact('notes')).toBeDefined();
	expect(summaries[0].focus).toBe('notes');
	expect(await chat.compact()).toBeUndefined();
});
