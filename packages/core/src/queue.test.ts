import type {
	ChatMessage,
	ChatModel,
	QueueModes,
	ReplyInput,
} from '@svarness/domain';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { Conversation, MessageQueue } from './index.ts';

const image = {
	name: 'a.png',
	mime: 'image/png',
	data: 'AA==',
	bytes: 1,
};

const other = { ...image, name: 'b.png', data: 'AQ==' };
const together: QueueModes = { steering: 'all', follow_up: 'all' };

function conversation(reply: ChatModel['reply'], modes?: QueueModes) {
	vi.useFakeTimers();
	onTestFinished(() => void vi.useRealTimers());

	const chat = new Conversation({
		model: { reply },
		queue_modes: modes && (() => modes),
	});

	onTestFinished(() => chat.dispose());

	return chat;
}

test('editing a middle message preserves its place and leaves the newest for Up', () => {
	const queue = new MessageQueue();
	queue.add('first');
	const middle = queue.add('second')!;
	const newest = queue.add('third');
	const edit = queue.take(middle.id)!;
	queue.add('edited', edit.images, edit.kind, edit.before);
	expect(queue.take()).toEqual(newest);
	expect(queue.items.map((item) => item.text)).toEqual([
		'first',
		'edited',
	]);
});

test('Send now joins undelivered steering with messages but stops at a command', () => {
	const queue = new MessageQueue();
	queue.add('first');
	queue.add('update', [], 'steer');
	const command = queue.add('/new', [], 'command');
	const later = queue.add('later');
	expect(queue.take_redirect().map((item) => item.text)).toEqual([
		'first',
		'update',
	]);
	expect(queue.take_redirect()).toEqual([]);
	expect(queue.items).toEqual([command, later]);
});

test('an edit goes to the front if the message after it has already gone out', () => {
	const queue = new MessageQueue();
	const first = queue.add('first', [image])!;
	queue.add('  ');
	queue.add('second');
	queue.add('third');

	const edit = queue.take(first.id)!;
	expect(queue.take(first.id)).toBeUndefined();
	expect(queue.shift().map((item) => item.text)).toEqual(['second']);
	queue.add('edited', edit.images, 'message', edit.before);
	expect(queue.items).toMatchObject([
		{ text: 'edited', images: [image] },
		{ text: 'third' },
	]);
});

test.each([
	{
		steering: 'one-at-a-time',
		steps: [['a'], ['b'], []],
		transcript: ['look', 'Looking', 'a', '', 'b', 'Done'],
	},
	{
		steering: 'all',
		steps: [['a\n\nb'], [], []],
		transcript: ['look', 'Looking', 'a\n\nb', 'Done'],
	},
] as const)(
	'steering $steering delivers each message once across tool steps',
	async ({ steering, steps, transcript }) => {
		const pending = Promise.withResolvers<void>();
		let input!: ReplyInput;

		const chat = conversation(
			(request) => {
				input = request;

				return pending.promise;
			},
			{ steering, follow_up: 'one-at-a-time' },
		);

		const sent = chat.send('look');
		input.on_event({ type: 'text', delta: 'Looking' });
		chat.enqueue('a', [image], 'steer');
		const follow_up = chat.enqueue('later');
		chat.enqueue('b', [], 'steer');

		const deliveries = steps.map(() => input.steer!());

		input.on_event({ type: 'text', delta: 'Done' });
		pending.resolve();
		await sent;

		expect(deliveries.map((step) => step.map((m) => m.text))).toEqual(
			steps,
		);
		expect(deliveries[0][0]).toMatchObject({
			role: 'user',
			images: [image],
		});
		expect(chat.messages.map((m) => m.text)).toEqual(transcript);
		expect(chat.turns.map((turn) => turn.user_text)).toEqual([
			'look',
			...steps.flat(),
		]);
		expect(chat.queue.items).toEqual([follow_up]);
	},
);

test.each([
	{
		mode: 'default',
		modes: undefined,
		expected: [
			{ text: 'two', images: [image] },
			{ text: 'three', images: [other] },
		],
	},
	{
		mode: 'all',
		modes: together,
		expected: [{ text: 'two\n\nthree', images: [image, other] }],
	},
])(
	'follow-ups ($mode) deliver images in order and wait at a queued command',
	async ({ modes, expected }) => {
		const sent: (ChatMessage | string)[] = [];
		let paused = false;

		const chat = conversation(async ({ messages }) => {
			sent.push(messages.at(-1)!);
		}, modes);

		chat.queue_paused = () => paused;
		chat.run_queued_command = (text) => {
			sent.push(text);
			paused = true;
		};

		const first = chat.send('one');
		chat.enqueue('two', [image]);
		chat.enqueue('three', [other]);
		chat.enqueue('/rewind', [], 'command');
		chat.enqueue('four');
		await first;
		await vi.runAllTimersAsync();
		expect(sent).toMatchObject([
			{ text: 'one' },
			...expected,
			'/rewind',
		]);
		expect(chat.queue.items).toMatchObject([{ text: 'four' }]);

		paused = false;
		chat.resume_queue();
		await vi.runAllTimersAsync();
		expect(sent.at(-1)).toEqual({ role: 'user', text: 'four' });
		expect(chat.queue.items).toEqual([]);
		expect(chat.phase).toBe('idle');
	},
);

test('rewinding joined prompts keeps each chip tied to its own image', async () => {
	const chat = conversation(async () => {}, together);
	const first = chat.send('one');
	chat.enqueue('before [Image #1]', [image]);
	chat.enqueue('after [Image #1]', [other]);
	await first;
	await vi.runAllTimersAsync();

	const { draft, images } = await chat.rewind(1, { files: false });
	expect(draft).toBe('before [Image #1]\n\nafter [Image #2]');
	expect(images).toEqual([image, other]);
});

test('reply listeners unsubscribe independently between queued replies', async () => {
	const chat = conversation(async () => {});
	const first_only = vi.fn();
	const both = vi.fn();
	const unsubscribe = chat.on_reply_end(first_only);
	chat.on_reply_end(both);

	const first = chat.send('one');
	chat.enqueue('two');
	await first;
	unsubscribe();
	await vi.runAllTimersAsync();

	expect(first_only.mock.calls).toMatchObject([
		[{ status: 'completed', queued: 1 }],
	]);
	expect(both.mock.calls).toMatchObject([
		[{ status: 'completed', queued: 1 }],
		[{ status: 'completed', queued: 0 }],
	]);
});

test('a failed Send now restores only the updates, with their images, for retry', async () => {
	const attempts: string[] = [];

	const chat = conversation(async ({ messages, on_event }) => {
		attempts.push(messages.at(-1)!.text);

		if (attempts.length === 1)
			on_event({ type: 'text', delta: 'Looking' });

		if (attempts.length === 2) throw new Error('offline');
	});

	const original = chat.send('original');
	const first = chat.enqueue('use this', [image]);
	const second = chat.enqueue('and this', [other]);
	chat.send_now();
	await original;
	await vi.runAllTimersAsync();
	expect(chat.error).toBe('offline');
	expect(chat.queue.items).toEqual([first, second]);
	expect(chat.messages.map((m) => m.text)).toEqual([
		'original',
		'Looking',
	]);

	await chat.send('retry');
	await vi.runAllTimersAsync();
	expect(attempts).toEqual([
		'original',
		'use this\n\nand this',
		'retry',
		'use this',
		'and this',
	]);
	expect(chat.queue.items).toEqual([]);
});

test.each([
	{ mode: 'single', modes: undefined, texts: ['a'], request: 'a' },
	{
		mode: 'joined',
		modes: together,
		texts: ['a', 'b'],
		request: 'a\n\nb',
	},
])(
	'a failed $mode send keeps the original items and waits for a successful turn',
	async ({ modes, texts, request }) => {
		const attempts: string[] = [];

		const chat = conversation(async ({ messages }) => {
			attempts.push(messages.at(-1)!.text);

			if (attempts.length === 1) throw new Error('offline');
		}, modes);

		const receipts: string[] = [];

		for (const text of texts) {
			const item = chat.enqueue(text)!;
			chat.queue.on_consumed(item.id, () => receipts.push(text));
		}

		await vi.runAllTimersAsync();
		expect(chat.error).toBe('offline');
		expect(attempts).toEqual([request]);
		expect(receipts).toEqual([]);
		expect(chat.queue.items.map((item) => item.text)).toEqual(texts);

		await chat.send('retry');
		await vi.runAllTimersAsync();
		expect(attempts).toEqual([request, 'retry', request]);
		expect(receipts).toEqual(texts);
		expect(chat.turns.map((turn) => turn.user_text)).toEqual([
			'retry',
			request,
		]);
		expect(chat.queue.items).toEqual([]);
	},
);
