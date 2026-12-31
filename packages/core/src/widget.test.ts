import type {
	WidgetPort,
	WidgetSource,
	WidgetValue,
} from '@svarness/domain';
import { tick } from '@svarness/domain/testing';
import { expect, onTestFinished, test } from 'vite-plus/test';
import {
	bound_text,
	Conversation,
	sent_messages,
	transcript_text,
	Widget,
	widget_text_bytes,
} from './index.ts';

test('widget text fits by UTF-8 bytes without splitting a character', () => {
	const exact = '😀'.repeat(widget_text_bytes / 4);
	expect(bound_text(exact)).toBe(exact);

	const note = '\n[truncated]';
	const prefix = 'x'.repeat(widget_text_bytes - note.length - 1);
	expect(bound_text(prefix + '😀'.repeat(4))).toBe(prefix + note);
});

function manual() {
	const state: {
		emit?: (value: WidgetValue) => void;
		signal?: AbortSignal;
		args?: Record<string, string>;
		starts: number;
	} = { starts: 0 };

	const source: WidgetSource = {
		name: 'counter',
		description: 'A test source.',
		args: {
			label: {
				type: 'string',
				required: true,
				description: 'Label.',
			},
		},
		start(args, emit, signal) {
			state.starts++;
			state.args = args;
			state.emit = emit;
			state.signal = signal;
			emit({ text: 'one\nsecond line', status: 'ok' });
		},
	};

	return { source, state };
}

test('a widget keeps the latest emitted value, bounds its text and stops once', async () => {
	const { source, state } = manual();
	const changes: string[] = [];

	const widget = new Widget(
		1,
		source,
		{ label: 'a' },
		{
			on_change: (w) => changes.push(`${w.value.text}|${w.live}`),
		},
	);

	await widget.ready();
	expect(widget.value).toEqual({
		text: 'one\nsecond line',
		status: 'ok',
	});
	expect(state.args).toEqual({ label: 'a' });
	state.emit!({
		text: 'x'.repeat(40_000),
		data: { n: 1 },
		status: 'ok',
	});
	expect(Buffer.byteLength(widget.value.text)).toBeLessThanOrEqual(
		widget_text_bytes,
	);
	expect(widget.value.text.endsWith('[truncated]')).toBe(true);
	expect(widget.value.data).toEqual({ n: 1 });
	state.emit!({
		text: 'big',
		data: 'y'.repeat(70_000),
		status: 'ok',
	});
	expect(widget.value.data).toBeUndefined();
	widget.stop();
	widget.stop();
	expect(widget.live).toBe(false);
	expect(state.signal!.aborted).toBe(true);
	state.emit!({ text: 'late', status: 'ok' });
	expect(widget.value.text).toBe('big');
	expect(changes.filter((c) => c.endsWith('|false'))).toHaveLength(1);
});

test('a source that throws or rejects becomes an error value without its message', async () => {
	const thrower: WidgetSource = {
		...manual().source,
		start() {
			throw new Error('secret path /home/x');
		},
	};

	const rejecter: WidgetSource = {
		...manual().source,
		async start() {
			throw new Error('secret path /home/x');
		},
	};

	for (const source of [thrower, rejecter]) {
		const widget = new Widget(1, source, {});
		await widget.ready();
		await tick();
		expect(widget.value).toEqual({
			text: 'Widget source failed.',
			status: 'error',
		});
		widget.stop();
	}
});

async function watched_reply() {
	const { source, state } = manual();
	let port!: WidgetPort;
	let result = '';

	const chat = new Conversation({
		sources: [source],
		model: {
			async reply({ widgets, on_event }) {
				port = widgets!;
				on_event({ type: 'text', delta: 'Watching.' });
				result = await port.watch('counter', { label: 'a' });
				on_event({ type: 'text', delta: ' After.' });
			},
		},
	});

	onTestFinished(() => chat.dispose());
	await chat.send('go');

	return { chat, state, port, result, reply: chat.messages[1] };
}

test('a model watch adds a marker to the reply, answers with the value and updates the record', async () => {
	const { chat, state, result, reply } = await watched_reply();
	expect(reply.text).toBe('Watching.\n\n::widget(id=1)\n\n After.');
	expect(result).toContain('widget 1');
	expect(result).toContain('one\nsecond line');
	expect(
		chat.widgets.map((w) => [w.id, w.source, w.in_reply]),
	).toEqual([[1, 'counter', true]]);
	expect(reply.widgets![0].live).toBe(true);
	const sent = sent_messages(chat.messages);
	state.emit!({ text: 'two', status: 'ok' });
	expect(reply.widgets![0].value.text).toBe('two');
	// A new value must not change earlier messages: they are cached.
	expect(sent_messages(chat.messages)).toEqual(sent);
	expect(transcript_text(reply)).toBe(
		'Watching.\n\n_Watching counter label=a; current value: two_\n\n After.',
	);
	chat.dispose();
	expect(state.signal!.aborted).toBe(true);
	expect(reply.widgets![0].live).toBe(false);
});

test('a widget the model started stays live and in its reply after the reply and the next turn end', async () => {
	const { chat, state, result, reply } = await watched_reply();
	expect(result).toContain('pin control');
	expect(result).toContain('Ctrl+P');
	expect(chat.phase).toBe('idle');
	expect(reply.widgets![0].live).toBe(true);
	expect(chat.widgets.map((w) => [w.id, w.pinned])).toEqual([
		[1, false],
	]);
	expect(state.signal!.aborted).toBe(false);

	await chat.send('thanks');
	expect(chat.widgets.map((w) => w.id)).toContain(1);
	expect(chat.pin(1)).toBe(true);
	expect(reply.widgets![0].live).toBe(true);
	expect(chat.pinned.map((w) => w.id)).toEqual([1]);
});

test('the model reads a widget later and the port rejects bad sources, arguments and stale replies', async () => {
	const { chat, port, reply } = await watched_reply();
	expect(port.sources.map((s) => s.name)).toEqual(['counter']);
	expect(port.read(1)).toMatch(
		/^one\nsecond line\n\n\(counter label=a; status ok; updated \d+s ago\)$/,
	);
	expect(() => port.read(9)).toThrow('No live widget 9');
	await expect(port.watch('counter', { label: 'b' })).rejects.toThrow(
		'This reply has ended',
	);
	expect(() => chat.watch('nope')).toThrow('Unknown source "nope"');
	expect(() => chat.watch('counter')).toThrow('needs label');
	expect(() =>
		chat.watch('counter', { label: 'a', extra: 'b' }),
	).toThrow('Unknown argument "extra"');
	expect(port.unwatch(1)).toContain('Stopped widget 1');
	expect(chat.widgets).toEqual([]);
	expect(reply.widgets![0].live).toBe(false);
});

test('a user watch has no marker and no reply; unwatch stops it', () => {
	const { source, state } = manual();

	const chat = new Conversation({
		model: { async reply() {} },
		sources: [source],
	});

	const widget = chat.watch('counter', { label: 'u' });
	expect(widget.in_reply).toBe(false);
	expect(chat.messages).toEqual([]);
	expect(chat.unwatch(widget.id)).toBe(true);
	expect(chat.unwatch(widget.id)).toBe(false);
	expect(state.signal!.aborted).toBe(true);
	chat.dispose();
	expect(() => chat.watch('counter', { label: 'u' })).toThrow(
		'ended',
	);
});

function saved_messages(chat: Conversation) {
	return chat.messages.map((m) => ({
		role: m.role,
		text: transcript_text(m),
		widgets: m.widgets?.map((w) => ({ ...w, value: { ...w.value } })),
	}));
}

test('restore stops every widget and brings back markers with the last value, not running', async () => {
	const { chat, state } = await watched_reply();
	const reply_signal = state.signal!;
	const user = chat.watch('counter', { label: 'u' });
	const starts = state.starts;
	chat.restore(saved_messages(chat));
	expect(reply_signal.aborted).toBe(true);
	expect(state.signal!.aborted).toBe(true);
	expect(user.live).toBe(false);
	expect(chat.widgets).toEqual([]);
	const message = chat.messages[1];
	expect(message.text).toBe('Watching.\n\n::widget(id=1)\n\n After.');
	expect(message.widgets![0]).toMatchObject({
		live: false,
		value: { text: 'one\nsecond line' },
	});
	expect(state.starts).toBe(starts);
});

test('transcript_text notes a widget once, ignores unknown ids and notes an unmarked widget at the end', () => {
	const widget = (id: number, text: string) => ({
		id,
		source: 'file',
		args: { path: 'a b.ts' },
		value: { text, status: 'ok' as const },
		updated_at: 0,
	});

	expect(
		transcript_text({
			role: 'assistant',
			text: 'a\n\n::widget(id=1)\n\n::widget(id=1)\n\n::widget(id=7)\n\nz',
			widgets: [widget(1, '  Hello   there\nsecond'), widget(2, '')],
		}),
	).toBe(
		'a\n\n_Watching file path="a b.ts"; current value: Hello there_\n\nz\n\n_Watching file path="a b.ts"; current value: (empty)_',
	);
});

test('rewinding drops widgets that belonged to the dropped replies', async () => {
	const { chat, state } = await watched_reply();
	await chat.rewind(0, { files: false });
	expect(chat.widgets).toEqual([]);
	expect(state.signal!.aborted).toBe(true);
});

test('a user watch is pinned, a reply widget is pinned on request, and unpinning stops it and shows it ended in its reply', async () => {
	const { chat, reply } = await watched_reply();
	chat.watch('counter', { label: 'u' });
	chat.watch('counter', { label: 'v' });
	expect(chat.pinned.map((w) => w.id)).toEqual([2, 3]);
	const record = reply.widgets![0];
	expect(record.pinned).toBeUndefined();
	expect(chat.pin(1)).toBe(true);
	expect(chat.pin(9)).toBe(false);
	expect(record.pinned).toBe(true);
	expect(chat.pinned.map((w) => w.id)).toEqual([1, 2, 3]);
	expect(chat.unwatch(1)).toBe(true);
	expect(record).toMatchObject({ pinned: false, live: false });
	expect(chat.pinned.map((w) => w.id)).toEqual([2, 3]);
});

test('the model pins through its port', async () => {
	const { source } = manual();
	let reply = '';

	const chat = new Conversation({
		model: {
			async reply(input) {
				await input.widgets!.watch('counter', { label: 'a' });
				reply = input.widgets!.pin(1);
			},
		},
		sources: [source],
	});

	await chat.send('go');
	expect(reply).toContain('Pinned widget 1');
	expect(chat.pinned.map((w) => w.id)).toEqual([1]);
	expect(chat.messages.at(-1)!.widgets![0].pinned).toBe(true);
	chat.dispose();
});

test('pins lists what a session keeps, and restore starts them again, linked to their reply record', async () => {
	const { chat, state } = await watched_reply();
	chat.pin(1);
	chat.watch('counter', { label: 'u' });
	const pins = chat.pins();
	expect(pins).toEqual([
		{ source: 'counter', args: { label: 'a' }, reply_id: 1 },
		{ source: 'counter', args: { label: 'u' } },
	]);

	const starts = state.starts;
	chat.restore(saved_messages(chat), [
		...pins,
		{ source: 'gone', args: {} },
	]);
	expect(state.starts).toBe(starts + 2);
	expect(chat.pinned.map((w) => [w.source, w.live])).toEqual([
		['counter', true],
		['counter', true],
	]);
	const record = chat.messages[1].widgets![0];
	expect(record).toMatchObject({ live: false, pinned: true });
	expect(chat.pinned.map((w) => w.id)).toEqual([2, 3]);
	expect(chat.pins()).toEqual(pins);
	chat.unwatch(2);
	expect(record.pinned).toBe(false);
});
