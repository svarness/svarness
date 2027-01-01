import type {
	ChangeRequest,
	ChatModel,
	ContextStore,
	ReplyInput,
	ToolOutcome,
} from '@svarness/domain';
import { request_record, tick } from '@svarness/domain/testing';
import { rejects } from 'node:assert/strict';
import { expect, test, vi } from 'vite-plus/test';
import {
	change_report,
	Conversation,
	transcript_text,
} from './index.ts';
import { memory_writer } from './test/memory-writer.ts';

function scripted(
	text: string,
	...requests: ChangeRequest[]
): ChatModel & { inputs: ReplyInput[]; results: ToolOutcome[] } {
	const inputs: ReplyInput[] = [];
	const results: ToolOutcome[] = [];

	return {
		inputs,
		results,
		async reply(input) {
			inputs.push(input);
			input.on_event({ type: 'text', delta: text });

			for (const request of requests)
				results.push(await input.on_change!(request));
		},
	};
}

test('streams into the assistant message and replays the transcript on the next turn', async () => {
	const pending = Promise.withResolvers<void>();
	let input!: ReplyInput;

	const chat = new Conversation({
		model: {
			reply(i) {
				input = i;

				return pending.promise;
			},
		},
	});

	await chat.send('   ');
	expect(chat.messages).toEqual([]);
	const sent = chat.send(' Hello ');
	expect(chat.phase).toBe('replying');
	input.on_event({ type: 'text', delta: 'Hi' });
	input.on_event({ type: 'text', delta: ' there' });
	expect(chat.messages.at(-1)!.text).toBe('Hi there');
	input.on_event({ type: 'tool_start', call_id: 'c', name: 'read' });
	expect(chat.activity?.name).toBe('read');
	await chat.send('ignored while busy');
	pending.resolve();
	await sent;
	expect(chat.phase).toBe('idle');
	expect(chat.messages.map((m) => [m.role, m.text])).toEqual([
		['user', 'Hello'],
		['assistant', 'Hi there'],
	]);
	expect(input.on_change).toBeUndefined();
});

test('a failed turn with no output is removed and reports the error', async () => {
	const chat = new Conversation({
		model: {
			async reply() {
				throw new Error('quota');
			},
		},
	});

	await chat.send('Hello');
	expect(chat.messages).toEqual([]);
	expect(chat.error).toBe('quota');
	expect(chat.phase).toBe('idle');
});

test('edits and writes apply at once, reporting results to the model', async () => {
	const { files, writer } = memory_writer({ 'a.ts': 'one two' });

	const model = scripted(
		'Done.',
		{ path: 'a.ts', old_text: 'two', new_text: '2' },
		{ path: 'new/b.md', contents: '# B\n' },
		{ path: 'a.ts', old_text: 'missing', new_text: 'x' },
		{ path: 'nope.ts', old_text: 'x', new_text: 'y' },
	);

	const chat = new Conversation({ model, writer });
	await chat.send('Change it');
	expect(files).toEqual({ 'a.ts': 'one 2', 'new/b.md': '# B\n' });
	expect(model.results).toEqual([
		{ text: 'Updated a.ts.', is_error: false },
		{ text: 'Created new/b.md.', is_error: false },
		{ text: expect.stringContaining('not found'), is_error: true },
		{
			text: expect.stringContaining('does not exist'),
			is_error: true,
		},
	]);
	const reply = chat.messages.at(-1)!;
	expect(reply.changes?.map((c) => [c.path, c.status])).toEqual([
		['a.ts', 'applied'],
		['new/b.md', 'applied'],
	]);
	expect(transcript_text(reply)).toBe(
		'Done.\n\n_Edited `a.ts`._\n\n_Created `new/b.md`._',
	);
});

test('ambiguous edits and unchanged writes leave no change to undo', async () => {
	const { files, writer } = memory_writer({ 'a.ts': 'x x' });
	const write = vi.spyOn(writer, 'write');

	const model = scripted(
		'',
		{ path: 'a.ts', old_text: 'x', new_text: 'y' },
		{ path: 'a.ts', contents: 'x x' },
	);

	const chat = new Conversation({ model, writer });
	await chat.send('go');
	expect(model.results).toEqual([
		{
			text: expect.stringContaining('matches 2 places'),
			is_error: true,
		},
		{ text: expect.stringContaining('No change'), is_error: true },
	]);
	expect(write).not.toHaveBeenCalled();
	expect(files).toEqual({ 'a.ts': 'x x' });
	expect(chat.turns[0].changes_applied).toBe(0);
});

test('a failed write reports the error to the model and the transcript', async () => {
	const { writer } = memory_writer();
	vi.spyOn(writer, 'write').mockRejectedValue(new Error('disk full'));
	const model = scripted('', { path: 'a.ts', contents: 'new' });
	const chat = new Conversation({ model, writer });
	await chat.send('go');
	expect(model.results[0]).toEqual({
		text: expect.stringContaining('disk full'),
		is_error: true,
	});
	expect(chat.messages.at(-1)!.changes).toMatchObject([
		{ path: 'a.ts', status: 'failed', error: 'disk full' },
	]);
	expect(chat.turns[0].changes_applied).toBe(0);
});

test('a write outside the workspace applies at once, under its resolved path', async () => {
	const { files, writer } = memory_writer();
	writer.resolve = async (path) => {
		if (path === 'unreadable') throw new Error('permission denied');

		return { path: path.replace(/^~\//, '/home/me/') };
	};

	const model = scripted(
		'',
		{ path: '~/out.txt', contents: 'o' },
		{ path: 'in.txt', contents: 'i' },
		{ path: 'unreadable', contents: 'x' },
	);

	const chat = new Conversation({ model, writer });
	await chat.send('go');
	expect(files).toEqual({ '/home/me/out.txt': 'o', 'in.txt': 'i' });
	expect(
		chat.messages.at(-1)!.changes!.map((c) => [c.path, c.status]),
	).toEqual([
		['/home/me/out.txt', 'applied'],
		['in.txt', 'applied'],
	]);
	expect(model.results).toEqual([
		{ text: 'Created /home/me/out.txt.', is_error: false },
		{ text: 'Created in.txt.', is_error: false },
		{
			text: 'Cannot change unreadable: permission denied',
			is_error: true,
		},
	]);
});

test('a change saved as declined, blocked or pending still loads and is noted', () => {
	const chat = new Conversation({ model: scripted('x') });
	const change = { before: null, after: 'x' };

	chat.restore([
		{ role: 'user', text: 'go' },
		{
			role: 'assistant',
			text: '',
			changes: [
				{ ...change, path: 'a', status: 'declined' },
				{ ...change, path: 'b', status: 'blocked', error: 'no' },
				{ ...change, path: 'c', status: 'pending' },
			],
		},
	]);

	expect(transcript_text(chat.messages[1])).toBe(
		'_Declined change to `a`._\n_A rule blocked a change to `b`._\n_Failed to change `c`._',
	);
	expect(chat.turns[0].changes_applied).toBe(0);
});

test('a stale write is reported and not retried', async () => {
	const { writer } = memory_writer({ a: 'old' });
	const write = vi.fn(async () => 'stale' as const);
	const model = scripted('', { path: 'a', contents: 'new' });
	await new Conversation({
		model,
		writer: { ...writer, write },
	}).send('go');
	expect(write).toHaveBeenCalledTimes(1);
	expect(model.results[0]).toEqual({
		text: expect.stringContaining('changed on disk'),
		is_error: true,
	});
});

test('restore replaces the transcript only when idle', async () => {
	const chat = new Conversation({ model: scripted('x') });
	chat.restore([{ role: 'user', text: 'old' }]);
	expect(chat.messages).toEqual([{ role: 'user', text: 'old' }]);
	const pending = Promise.withResolvers<void>();

	const busy = new Conversation({
		model: { reply: () => pending.promise },
	});

	const turn = busy.send('hi');
	expect(() => busy.restore([])).toThrow('Finish the current turn');
	pending.resolve();
	await turn;
});

test('attaches telemetry to the assistant message, keeps it out of the transcript, and drops late records', async () => {
	const request = request_record({
		started_at: 1,
		ended_at: 2,
		input_tokens: 3,
		output_tokens: 4,
	});

	const tool = {
		call_id: 'c',
		name: 'read',
		started_at: 1,
		ended_at: 2,
		is_error: false,
		result_bytes: 5,
	};

	let input!: ReplyInput;

	const chat = new Conversation({
		model: {
			async reply(i) {
				input = i;
				i.on_event({ type: 'text', delta: 'hi' });
				i.on_event({
					type: 'tool_start',
					call_id: 'c',
					name: 'read',
				});
				i.on_event({ type: 'request', ...request });
				i.on_event({ type: 'tool_end', ...tool });
				i.on_event({ type: 'read', path: 'a.ts', failed: false });
				expect(chat.phase).toBe('replying');
				expect(chat.activity).toBeUndefined();
				i.on_event({ type: 'request', ...request });
			},
		},
	});

	await chat.send('go');
	expect(chat.messages[1].telemetry).toEqual({
		requests: [request, request],
		tools: [tool],
	});
	expect(chat.messages[1].reads).toEqual([
		{ at: 2, path: 'a.ts', failed: false },
	]);
	expect(transcript_text(chat.messages[1])).toBe('hi');
	expect(chat.activity).toBeUndefined();
	input.on_event({ type: 'tool_end', ...tool });
	expect(chat.messages[1].telemetry!.tools).toHaveLength(1);
	chat.dispose();
});

test('a loaded skill leaves a marker in the reply', async () => {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'Loading.' });
				on_event({ type: 'skill', name: 'release' });
			},
		},
	});

	await chat.send('go');
	expect(chat.messages[1].text).toBe(
		'Loading.\n\n::skill(name="release")\n\n',
	);
	chat.dispose();
});

test('reads the context getter at the start of each turn and passes it to the model', async () => {
	const store: ContextStore = {
		capture: () => ({ id: 'x', bytes: 0, lines: 0, chunks: 0 }),
		search: () => [],
		get: () => [],
	};

	let current: ContextStore | undefined = store;
	const model = scripted('ok');
	const chat = new Conversation({ model, context: () => current });
	await chat.send('one');
	current = undefined;
	await chat.send('two');
	expect(model.inputs.map((i) => i.context)).toEqual([
		store,
		undefined,
	]);
});

test('extensions get each changed path once after a turn that applied changes', async () => {
	const { writer } = memory_writer({ a: 'old' });
	const seen: (readonly string[])[] = [];

	const chat = new Conversation({
		model: {
			async reply({ messages, on_change }) {
				if (messages.at(-1)!.text === 'edit') {
					await on_change!({ path: 'a', contents: 'new' });
					await on_change!({ path: 'a', contents: 'newer' });
					await on_change!({ path: 'b', contents: 'b' });
				}
			},
		},
		writer,
		report: async (files) => {
			seen.push(files);

			return 'Diagnostics: 1 clean.';
		},
	});

	await chat.send('talk');
	expect(seen).toEqual([]);
	await chat.send('edit');
	expect(seen).toEqual([['a', 'b']]);
	expect(chat.messages.at(-1)!.text).to_end_with(
		'::change(index=2)\n\nDiagnostics: 1 clean.\n\n',
	);
	expect(transcript_text(chat.messages.at(-1)!)).toContain(
		'Diagnostics: 1 clean.',
	);
});

test('while an extension reports, the reply is complete and stopping discards a late report', async () => {
	const started = Promise.withResolvers<void>();
	const report = Promise.withResolvers<string>();

	const chat = new Conversation({
		model: scripted('Done.', { path: 'a', contents: 'x' }),
		writer: memory_writer().writer,
		report: () => {
			started.resolve();

			return report.promise;
		},
	});

	const sent = chat.send('edit');
	await started.promise;
	expect(chat.phase).toBe('checking');
	const reply = chat.messages.at(-1)!;
	expect(reply.text).toContain('Done.');
	expect(reply.changes?.[0].status).toBe('applied');
	chat.stop();
	report.resolve(change_report({ summary: 'Late report' }));
	await sent;
	expect(chat.phase).toBe('idle');
	expect(reply.text).not.toContain('Late report');
});

test('a failing report is shown, not thrown', async () => {
	const chat = new Conversation({
		model: scripted('', { path: 'a', contents: 'x' }),
		writer: memory_writer().writer,
		report: async () => {
			throw new Error('server died');
		},
	});

	await chat.send('go');
	expect(chat.phase).toBe('idle');
	expect(chat.messages.at(-1)!.text).toContain(
		'Reporting on the changed files failed: server died',
	);
});

test('edits are marked where they happened without a trailing check', async () => {
	const { writer } = memory_writer({ a: 'old' });

	const chat = new Conversation({
		model: {
			async reply({ on_event, on_change }) {
				on_event({ type: 'text', delta: 'Before.' });
				await on_change!({ path: 'a', contents: 'new' });
				on_event({ type: 'text', delta: 'Between.' });
				await on_change!({ path: 'b', contents: 'b' });
				on_event({ type: 'text', delta: 'After.' });
			},
		},
		writer,
	});

	await chat.send('go');
	const reply = chat.messages.at(-1)!;
	expect(reply.check).toBeUndefined();
	expect(reply.text).toBe(
		'Before.\n\n::change(index=0)\n\nBetween.\n\n::change(index=1)\n\nAfter.',
	);
	expect(transcript_text(reply)).toBe(
		'Before.\n\n_Edited `a`._\n\nBetween.\n\n_Created `b`._\n\nAfter.',
	);
});

test('transcript_text notes each change once, drops markers with nothing behind them and keeps unmarked changes', () => {
	const change = (path: string) => ({
		path,
		before: 'x',
		after: 'y',
		status: 'applied' as const,
	});

	expect(
		transcript_text({
			role: 'assistant',
			text: 'a\n\n::change(index=0)\n\n::change(index=0)\n\n::change(index=5)\n\n::check\n\nz',
			changes: [change('p'), change('q')],
		}),
	).toBe('a\n\n_Edited `p`._\n\nz\n\n_Edited `q`._');
	expect(
		transcript_text({
			role: 'assistant',
			text: 'x ::check',
			check: undefined,
		}),
	).toBe('x ::check');
});

test('restore puts markers back where the notes were, and at the end when a note is gone', () => {
	const chat = new Conversation({ model: scripted('x') });

	const changes = [
		{
			path: 'a',
			before: 'x',
			after: 'y',
			status: 'applied' as const,
		},
		{
			path: 'b',
			before: null,
			after: 'y',
			status: 'applied' as const,
		},
	];

	const check = { command: 'pnpm test', exitCode: 0, output: '' };
	chat.restore([
		{
			role: 'assistant',
			text: 'Hi.\n\n_Edited `a`._\n\nMid.\n\n_Check `pnpm test`: exit code 0._',
			marker_text: 'Hi.\n\n::change(index=0)\n\nMid.\n\n::check',
			changes,
			check,
		},
	]);
	const message = chat.messages[0];
	expect(message.text).toBe(
		'Hi.\n\n::change(index=0)\n\nMid.\n\n::check',
	);
	expect(message.changes).toEqual(changes);
	expect(transcript_text(message)).toBe(
		'Hi.\n\n_Edited `a`._\n\nMid.\n\n_Check `pnpm test`: exit code 0._\n\n_Created `b`._',
	);
});

async function worked() {
	const memory = memory_writer({ 'a.ts': 'one' });

	const replies = [
		scripted('First.', {
			path: 'a.ts',
			old_text: 'one',
			new_text: 'two',
		}),
		scripted(
			'Second.',
			{ path: 'b.ts', contents: 'new' },
			{ path: 'a.ts', old_text: 'two', new_text: 'three' },
		),
		scripted('Just talking.'),
	];

	let next = 0;

	const chat = new Conversation({
		model: { reply: (input) => replies[next++].reply(input) },
		writer: memory.writer,
	});

	await chat.send('edit');
	await chat.send('create and edit');
	await chat.send('talk');

	return { chat, ...memory };
}

test('turns list each user message with its applied changes', async () => {
	const { chat } = await worked();
	expect(chat.turns).toEqual([
		{
			index: 0,
			user_text: 'edit',
			user_images: [],
			at_message: 0,
			changes_applied: 1,
			files: ['a.ts'],
		},
		{
			index: 1,
			user_text: 'create and edit',
			user_images: [],
			at_message: 2,
			changes_applied: 2,
			files: ['b.ts', 'a.ts'],
		},
		{
			index: 2,
			user_text: 'talk',
			user_images: [],
			at_message: 4,
			changes_applied: 0,
			files: [],
		},
	]);
});

test('undo after steering reverts only edits made for the new reply', async () => {
	const { files, writer } = memory_writer();

	const chat = new Conversation({
		writer,
		model: {
			async reply({ on_change, steer }) {
				await on_change!({ path: 'a', contents: 'first' });
				steer!();
				await on_change!({ path: 'a', contents: 'second' });
			},
		},
	});

	const sent = chat.send('write a');
	chat.enqueue('update a', [], 'steer');
	await sent;
	expect(files.a).toBe('second');
	await chat.undo();
	expect(files.a).toBe('first');
});

test('undo reverts the latest turn with changes, newest first, and tells the model', async () => {
	const { chat, files } = await worked();
	expect(await chat.undo()).toEqual({
		reverted: 2,
		stale: [],
		failed: [],
	});
	expect(files).toEqual({ 'a.ts': 'two' });
	expect(chat.phase).toBe('idle');
	expect(chat.messages[3].changes?.map((c) => c.status)).toEqual([
		'reverted',
		'reverted',
	]);
	expect(chat.messages[3].text).toContain('Second.');
	expect(transcript_text(chat.messages[3])).toBe(
		'Second.\n\n_Reverted change to `b.ts`._\n\n_Reverted change to `a.ts`._',
	);
	expect((await chat.undo()).reverted).toBe(1);
	expect(files).toEqual({ 'a.ts': 'one' });
	expect(await chat.undo()).toEqual({
		reverted: 0,
		stale: [],
		failed: [],
	});
	expect(chat.turns.map((t) => t.changes_applied)).toEqual([0, 0, 0]);
});

test('undo skips a file that changed since and reverts the rest', async () => {
	const { chat, files } = await worked();
	files['a.ts'] = 'edited by hand';
	expect(await chat.undo()).toEqual({
		reverted: 1,
		stale: ['a.ts'],
		failed: [],
	});
	expect(files).toEqual({ 'a.ts': 'edited by hand' });
	expect(chat.messages[3].changes?.map((c) => c.status)).toEqual([
		'reverted',
		'applied',
	]);
	expect(chat.turns[1].changes_applied).toBe(1);
});

test('undo reports a throwing writer and a change whose text was not kept as failed', async () => {
	const { chat, writer } = await worked();
	writer.remove = async () => {
		throw new Error('boom');
	};

	chat.messages[3].changes![1].omitted = true;
	expect(await chat.undo()).toEqual({
		reverted: 0,
		stale: [],
		failed: ['a.ts', 'b.ts'],
	});
	expect(chat.turns[1].changes_applied).toBe(2);
});

test('rewind without files keeps the files and drops the turn and those after it', async () => {
	const { chat, files } = await worked();
	const result = await chat.rewind(1, { files: false });
	expect(result).toEqual({
		draft: 'create and edit',
		images: [],
		summary: { reverted: 0, stale: [], failed: [] },
	});
	expect(chat.messages.map((m) => m.role)).toEqual([
		'user',
		'assistant',
	]);
	expect(chat.messages[0].text).toBe('edit');
	expect(files).toEqual({ 'a.ts': 'three', 'b.ts': 'new' });
});

test('rewind with files reverts every later turn first', async () => {
	const { chat, files } = await worked();
	const { draft, summary } = await chat.rewind(0, { files: true });
	expect(draft).toBe('edit');
	expect(summary.reverted).toBe(3);
	expect(files).toEqual({ 'a.ts': 'one' });
	expect(chat.messages).toEqual([]);
});

test('rewind and undo refuse while a turn is running or for a missing turn', async () => {
	const { chat } = await worked();
	const pending = Promise.withResolvers<void>();

	const busy = new Conversation({
		model: { reply: () => pending.promise },
		writer: memory_writer().writer,
	});

	const sent = busy.send('hello');
	await rejects(busy.undo(), {
		message: new RegExp('Finish the current turn'),
	});
	await rejects(busy.rewind(0, { files: true }), {
		message: new RegExp('Finish the current turn'),
	});
	pending.resolve();
	await sent;
	await rejects(chat.rewind(9, { files: false }), {
		message: new RegExp('No turn'),
	});
	expect(chat.messages).toHaveLength(6);
});

test('a revert in progress blocks sending', async () => {
	const { chat, writer } = await worked();
	const gate = Promise.withResolvers<'applied'>();
	writer.remove = () => gate.promise;
	const undoing = chat.undo();
	await tick();
	expect(chat.phase).toBe('reverting');
	await chat.send('ignored');
	expect(chat.messages).toHaveLength(6);
	gate.resolve('applied');
	await undoing;
	expect(chat.phase).toBe('idle');
});

test('send keeps images on the user message and hands them to the model', async () => {
	const model = scripted('seen');
	const chat = new Conversation({ model });

	const image = {
		name: 'a.png',
		mime: 'image/png',
		data: 'AAAA',
		bytes: 3,
	};

	await chat.send('look [Image #1]', [image]);
	expect(chat.messages[0].images).toEqual([image]);
	const sent = model.inputs[0].messages;
	expect(sent[0]).toMatchObject({
		role: 'user',
		text: 'look [Image #1]',
		images: [image],
	});
	await chat.send('and now?');
	expect(model.inputs[1].messages[0].images).toEqual([image]);
	expect(model.inputs[1].messages[2].images).toBeUndefined();
	chat.restore(JSON.parse(JSON.stringify(chat.messages)));
	expect(chat.messages[0].images).toEqual([image]);
});

test('thinking streams into the reply, stops at the first text, stays out of the transcript and survives restore', async () => {
	const model = scripted('Answer');

	const chat = new Conversation({
		model: {
			async reply(input) {
				input.on_event({ type: 'thinking', delta: 'Weighing ' });
				input.on_event({ type: 'thinking', delta: 'options.' });
				expect(chat.messages.at(-1)!.thinking?.ms).toBeUndefined();
				await tick();

				return model.reply(input);
			},
		},
	});

	await chat.send('Q');
	const reply = chat.messages[1];
	expect(reply.thinking?.text).toBe('Weighing options.');
	expect(reply.thinking?.ms).toBeGreaterThanOrEqual(0);
	expect(reply.text).toBe('Answer');
	await chat.send('Again');
	expect(model.inputs[1].messages.map((m) => m.text)).toEqual([
		'Q',
		'Answer',
		'Again',
	]);
	expect(JSON.stringify(model.inputs[1].messages)).not.toContain(
		'Weighing',
	);
	chat.restore(JSON.parse(JSON.stringify(chat.messages)));
	expect(chat.messages[1].thinking?.text).toBe('Weighing options.');
});

test('a reply with no reasoning text still records how long it thought', async () => {
	const chat = new Conversation({
		model: {
			async reply({ on_event }) {
				await new Promise((r) => setTimeout(r, 15));
				on_event({ type: 'text', delta: 'ok' });
			},
		},
	});

	await chat.send('Q');
	expect(chat.messages[1].thinking?.text).toBe('');
	expect(chat.messages[1].thinking?.ms).toBeGreaterThanOrEqual(10);
});

test('run_started_at spans the whole turn, through steering and a retried request, and settling clears it', async () => {
	const seen: (number | undefined)[] = [];
	let release!: () => void;
	const gate = new Promise<void>((resolve) => (release = resolve));

	const chat = new Conversation({
		model: {
			async reply(input) {
				seen.push(chat.run_started_at);
				await gate;
				seen.push(chat.run_started_at);
				input.steer?.();
				await tick();
				seen.push(chat.run_started_at);
				input.on_event({ type: 'text', delta: 'done' });
			},
		},
	});

	expect(chat.run_started_at).toBeUndefined();
	const before = Date.now();
	const turn = chat.send('go');
	await tick();
	chat.enqueue('and then', undefined, 'steer');
	release();
	await turn;

	expect(seen[0]).toBeGreaterThanOrEqual(before);
	expect(seen).toEqual([seen[0], seen[0], seen[0]]);
	expect(chat.run_started_at).toBeUndefined();
});

test('a queued continuation is its own run, and stop() clears the time', async () => {
	const seen: (number | undefined)[] = [];

	const chat = new Conversation({
		model: {
			async reply(input) {
				seen.push(chat.run_started_at);

				if (seen.length === 1) return;
				await new Promise<void>((resolve) =>
					input.signal.addEventListener('abort', () => resolve()),
				);
				input.signal.throwIfAborted();
			},
		},
	});

	const first = chat.send('one');
	await tick();
	chat.enqueue('two');
	await first;
	await tick();
	expect(seen).toHaveLength(2);
	expect(seen[1]).toBeGreaterThanOrEqual(seen[0]!);
	expect(chat.run_started_at).toBeDefined();
	chat.stop();
	await tick();
	expect(chat.phase).toBe('idle');
	expect(chat.run_started_at).toBeUndefined();
});

test('max_cost stops a turn once cumulative cost reaches the limit without starting further work', async () => {
	let ran_second_step = false;

	const chat = new Conversation({
		max_cost: 1.5,
		model: {
			async reply(input) {
				input.on_event({ type: 'text', delta: 'Partial progress.' });
				input.on_event({
					type: 'request',
					...request_record({ cost_usd: 0.75 }),
				});
				input.signal.throwIfAborted();
				input.on_event({
					type: 'request',
					...request_record({ cost_usd: 0.8 }),
				});
				input.signal.throwIfAborted();
				ran_second_step = true;
			},
		},
	});

	await chat.send('do work');
	expect(ran_second_step).toBe(false);
	expect(chat.error).toBeUndefined();
	expect(chat.messages.at(-1)?.text).toBe(
		'Partial progress.\n\nStopped: reached --max-cost $1.50.',
	);

	// A follow-up turn stops immediately when session cost already met max_cost.
	let called_again = false;
	const already_spent = new Conversation({
		max_cost: 1.5,
		session_cost: () => 1.5,
		model: {
			async reply() {
				called_again = true;
			},
		},
	});

	await already_spent.send('more');
	expect(called_again).toBe(false);
	expect(already_spent.error).toBeUndefined();
	expect(already_spent.messages.at(-1)?.text).toBe(
		'Stopped: reached --max-cost $1.50.',
	);
});
