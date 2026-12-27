import type { Context } from '@svarness/ai';
import { Conversation } from '@svarness/core';
import type {
	ChatModel,
	SummarizeInput,
	WorkspaceTools,
} from '@svarness/domain';
import { expect, test, vi } from 'vite-plus/test';
import { compaction_plan } from './compaction.ts';
import {
	bind_model,
	ContextOverflowError,
	replay,
} from './protocol.ts';
import {
	assistant_message,
	model_info,
	tool_call,
} from './test/tool-reply.ts';

function long_turn(
	reads: number,
	{
		usage = () => 0,
		fail,
		short,
		keep = 1500,
		summarize = async () => ({
			summary: 'Read the files.',
			tokens: 5,
		}),
		enabled = true,
	}: {
		usage?: (request: number) => number;
		fail?: (request: number) => boolean;
		short?: (request: number) => boolean;
		keep?: number;
		summarize?: NonNullable<ChatModel['summarize']>;
		enabled?: boolean;
	},
) {
	const requests: Context[] = [];
	const summaries: SummarizeInput[] = [];
	let read = 0;

	const tools: WorkspaceTools = {
		read: async (path) => path + 'x'.repeat(4000),
		list: async () => '',
		codemode: async () => '',
	};

	const model = bind_model(async (build, _signal, stream, think) => {
		requests.push(build(model_info));

		if (fail?.(requests.length)) throw new ContextOverflowError();

		if (short?.(requests.length)) {
			think?.('Discarded reasoning');
			stream?.('Cut o');

			return {
				...assistant_message('Cut o'),
				stopReason: 'length',
				usage: { ...assistant_message('').usage, output: 2 },
				context_window: 10_000,
				max_output: 1000,
			};
		}

		const asks = read++ < reads;

		const reply = assistant_message(
			asks
				? [tool_call(`r${read}`, 'read', { path: `f${read}` })]
				: 'Done.',
		);

		if (!asks) stream?.('Done.');
		reply.usage = { ...reply.usage, input: usage(requests.length) };

		return { ...reply, context_window: 10_000 };
	}, tools);

	const chat = new Conversation({
		model: {
			...model,
			plan_compaction: compaction_plan,
			summarize(input) {
				summaries.push(input);

				return summarize(input);
			},
		},
		sources: [
			{
				name: 'counter',
				description: 'Test counter',
				args: {},
				start: (_, emit) => emit({ text: 'one', status: 'ok' }),
			},
		],
		compaction: () => ({
			enabled,
			reserve_tokens: 1000,
			keep_recent_tokens: keep,
		}),
	});

	return { chat, requests, summaries };
}

const result_ids = ({ messages }: Context) =>
	messages.flatMap((m) =>
		m.role === 'toolResult' ? [m.toolCallId] : [],
	);

test('a turn that fills the window is compacted before its next request, and keeps its request and latest rounds', async () => {
	// The third request is under the threshold until its tool result is added.
	const { chat, requests, summaries } = long_turn(4, {
		usage: (n) => (n === 3 ? 8500 : 100),
	});

	await chat.send('Read them all');

	expect(chat.error).toBeUndefined();
	expect(summaries).toHaveLength(1);
	expect(requests.map(result_ids)).toEqual([
		[],
		['r1'],
		['r1', 'r2'],
		['r3'],
		['r3', 'r4'],
	]);

	const [summary, request] = requests[3].messages;
	expect(summary.content).toContain('Read the files.');
	expect(summary.content).toContain('the first tool calls');
	expect(request.content).toBe('Read them all');
	expect(chat.messages[0].compaction).toMatchObject({
		turns: 0,
		split: true,
	});

	const summarised = JSON.stringify(
		replay(summaries[0].messages, model_info),
	);

	expect(summarised).toContain('Read them all');
	expect(summarised).toContain('"r2"');
	expect(summarised).not.toContain('"r3"');

	// The next turn extends the same messages, so they stay cached.
	await chat.send('next');
	const sent = requests.at(-1)!.messages;
	expect(result_ids(requests.at(-1)!)).toEqual(['r3', 'r4']);
	expect(sent.slice(0, 2).map((m) => m.content)).toEqual([
		summary.content,
		request.content,
	]);
	expect(sent.at(-1)?.content).toBe('next');
	chat.dispose();
});

test('a widget note is not a cut after the latest unread tool result', async () => {
	const { chat, requests } = long_turn(2, {
		keep: 500,
		usage(n) {
			if (n === 1) chat.watch('counter', {});

			return n === 2 ? 8500 : 100;
		},
	});

	await chat.send('go');
	expect(chat.error).toBeUndefined();
	expect(result_ids(requests[2])).toEqual(['r2']);
	expect(requests[2].messages.at(-1)?.role).toBe('toolResult');
	chat.dispose();
});

test('a request that does not fit is compacted and sent again once', async () => {
	const { chat, requests, summaries } = long_turn(4, {
		fail: (n) => n === 4,
	});

	await chat.send('Read them all');

	expect(chat.error).toBeUndefined();
	expect(summaries).toHaveLength(1);
	expect(result_ids(requests[3])).toEqual(['r1', 'r2', 'r3']);
	expect(result_ids(requests[4])).toEqual(['r3']);
	expect(chat.messages[1].text).toContain('Done.');
	chat.dispose();

	const stuck = long_turn(4, { fail: (n) => n >= 4 });
	await stuck.chat.send('Read them all');
	expect(stuck.requests).toHaveLength(5);
	expect(stuck.chat.error).toContain('no longer fits');
	stuck.chat.dispose();
});

test('a new message that does not fit is sent again after older turns are compacted', async () => {
	const { chat, requests } = long_turn(3, { fail: (n) => n === 5 });
	await chat.send('Read them all');
	await chat.send('next');
	expect(chat.error).toBeUndefined();
	expect(requests).toHaveLength(6);
	expect(requests[5].messages.at(-1)).toMatchObject({
		role: 'user',
		content: 'next',
	});
	expect(chat.messages.at(-1)?.text).toBe('Done.');
	chat.dispose();
});

test('with compaction off, or when the summary fails, the turn goes on until a request does not fit', async () => {
	const off = long_turn(4, {
		enabled: false,
		usage: () => 9500,
		fail: (n) => n === 4,
	});

	await off.chat.send('go');
	expect(off.summaries).toHaveLength(0);
	expect(off.chat.error).toContain('no longer fits');
	off.chat.dispose();

	const failing = long_turn(4, {
		usage: () => 9500,
		summarize: async () => {
			throw new Error('no summary');
		},
	});

	await failing.chat.send('go');
	expect(result_ids(failing.requests.at(-1)!)).toHaveLength(4);
	expect(failing.chat.error).not.toBe('no summary');
	failing.chat.dispose();
});

test('when a summary cannot get under the threshold, the turn does not summarise every round', async () => {
	const { chat, summaries } = long_turn(8, { usage: () => 9500 });
	await chat.send('go');
	expect(summaries.length).toBeLessThanOrEqual(2);
	chat.dispose();
});

test('stopping during a mid-turn summary stops the turn', async () => {
	const { chat, requests } = long_turn(4, {
		usage: () => 9500,
		summarize: ({ signal }) =>
			new Promise((_, reject) => {
				signal.addEventListener('abort', () => reject(signal.reason));
				queueMicrotask(() => chat.stop());
			}),
	});

	await chat.send('go');
	const count = requests.length;
	expect(chat.messages[1].text).toContain('_Stopped._');
	expect(chat.messages[0].compaction).toBeUndefined();
	expect(requests).toHaveLength(count);
	chat.dispose();
});

test('a reply cut short by a nearly full window is asked for again after compacting', async () => {
	const { chat, requests, summaries } = long_turn(3, {
		short: (n) => n === 4,
	});

	await chat.send('go');
	expect(chat.error).toBeUndefined();
	expect(summaries).toHaveLength(1);
	expect(requests[4].messages.at(-1)?.role).toBe('toolResult');
	expect(chat.messages[1].text).toBe('Done.');
	expect(chat.messages[1].thinking?.text).toBe('');
	await chat.send('next');
	expect(JSON.stringify(requests.at(-1)?.messages)).not.toContain(
		'Cut o',
	);
	chat.dispose();
});

test('a normal stop over the context window is retried only once', async () => {
	const { chat, requests, summaries } = long_turn(3, {
		usage: (n) => (n >= 4 ? 10_001 : 100),
	});

	await chat.send('go');
	expect(requests).toHaveLength(5);
	expect(summaries).toHaveLength(1);
	expect(result_ids(requests[4])).toEqual(['r3']);
	expect(chat.error).toContain('no longer fits');
	expect(chat.messages[1].text).not.toContain('Done.');
	chat.dispose();
});

test('a failed resend keeps the summary of the turns it replaced', async () => {
	const { chat, requests } = long_turn(3, {
		fail: (n) => n >= 5 && n < 7,
	});

	await chat.send('Read them all');
	await chat.send('y'.repeat(8000));
	expect(chat.error).toContain('no longer fits');
	await chat.send('go on');
	const sent = JSON.stringify(requests.at(-1)!.messages);
	expect(sent).toContain('Read the files.');
	expect(sent).toContain('yyyy');
	chat.dispose();
});

test('steering does not let a summary replace results the model has not read', async () => {
	const { chat, requests, summaries } = long_turn(3, {
		usage(n) {
			if (n === 3)
				chat.enqueue('Also check the tests', undefined, 'steer');

			return n === 3 ? 9500 : 100;
		},
	});

	await chat.send('go');
	expect(summaries).toHaveLength(1);
	expect(result_ids(requests[3])).toContain('r3');
	expect(requests[3].messages.at(-1)).toMatchObject({
		content: [{ type: 'text', text: 'Also check the tests' }],
	});
	chat.dispose();
});

test('a long turn compacts again once it has been back under the threshold', async () => {
	// The next request must be newer than the compaction estimate.
	let now = Date.now();
	using clock = vi.spyOn(Date, 'now');
	clock.mockImplementation(() => ++now);

	const { chat, requests, summaries } = long_turn(8, {
		usage: (n) => (n === 3 || n === 7 ? 9500 : 100),
	});

	await chat.send('go');
	expect(chat.error).toBeUndefined();
	expect(summaries).toHaveLength(2);
	expect(summaries[1].previous).toBe('Read the files.');
	expect(requests.at(-1)!.messages[1].content).toBe('go');
	expect(result_ids(requests.at(-1)!).at(-1)).toBe('r8');
	chat.dispose();
});
