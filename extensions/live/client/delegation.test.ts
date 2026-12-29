import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { create_delegation } from './delegation.ts';
import { parse_event, read_replies } from './events.ts';

function session() {
	const controller = new AbortController();
	const fetch = vi.fn<typeof globalThis.fetch>();
	vi.stubGlobal('fetch', fetch);
	onTestFinished(() => void vi.unstubAllGlobals());
	const send = vi.fn();
	const status = vi.fn();

	const { receive, reply } = create_delegation({
		token: 'local',
		send,
		status,
		signal: controller.signal,
	});

	const speech = (
		start_ms: number | undefined,
		delta: string,
		speaker: 'input' | 'output' = 'input',
	) =>
		receive({
			type: `session.${speaker}_transcript.delta`,
			start_ms,
			delta,
		});

	const request = (id: string, offset_ms = 1000, target = 'client') =>
		receive({
			type: 'session.delegation.created',
			offset_ms,
			delegation: { id, target },
		});

	return {
		controller,
		fetch,
		send,
		status,
		reply,
		speech,
		request,
	};
}

test('only client delegations post a transcript and speak the matching answer', async () => {
	const { speech, request, fetch, send, controller } = session();

	fetch.mockResolvedValue(
		Response.json({ text: 'All tests passed.' }),
	);
	speech(900, ' tests.');
	speech(500, 'Run the');
	speech(100, 'Which check?', 'output');
	speech(1200, 'Later question');
	expect(
		parse_event(
			JSON.stringify({
				type: 'session.output_audio.delta',
				delta: 'encoded audio',
			}),
		),
	).toBeUndefined();
	request('other', 1000, 'responses');
	expect(fetch).not.toHaveBeenCalled();
	request('one');
	request('one');
	expect(fetch).toHaveBeenCalledOnce();
	const [url, init] = fetch.mock.calls[0];
	expect(url).toBe('/delegate');
	expect(init).toMatchObject({
		method: 'POST',
		headers: {
			Authorization: 'Bearer local',
			'Content-Type': 'application/json',
		},
		signal: controller.signal,
	});
	expect(await new Response(init?.body).json()).toEqual({
		delegation_id: 'one',
		task: expect.stringMatching(
			/GPT-Live: Which check\?\nUser: Run the tests\.$/,
		),
	});
	await vi.waitFor(() =>
		expect(send).toHaveBeenCalledWith({
			type: 'session.commentary.append',
			delegation_id: 'one',
			event_id: expect.any(String),
			content: 'All tests passed.',
		}),
	);
});

test('asks for clarification instead of rerunning a stale request', () => {
	const { request, speech, fetch, send } = session();
	request('missing');
	speech(500, 'Late words');
	speech(1200, '. ');
	speech(1400, 'Ready?', 'output');
	request('stale', 2000);
	expect(fetch).not.toHaveBeenCalled();
	expect(
		send.mock.calls.map(([event]) => event.delegation_id),
	).toEqual(['missing', 'stale']);
	expect(send.mock.calls[1][0].content).toContain('repeat');
});

test('distinct untimed requests both reach the agent', () => {
	const { speech, request, fetch } = session();
	fetch.mockResolvedValue(Response.json({ text: 'Done' }));
	speech(undefined, 'List sessions');
	request('a');
	speech(undefined, 'Send the answer');
	request('b');
	expect(fetch).toHaveBeenCalledTimes(2);
});

test('overlapping results keep their IDs and split long answers without losing text', async () => {
	const { speech, request, fetch, send, status } = session();
	const first = Promise.withResolvers<Response>();
	const text = '🌻'.repeat(200);
	fetch
		.mockReturnValueOnce(first.promise)
		.mockResolvedValueOnce(Response.json({ text }));
	speech(200, 'Run tests.');
	request('first');
	speech(2000, 'Check the build.');
	request('second', 2500);
	await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
	const updates = send.mock.calls.map(([event]) => event);
	expect(
		updates.every((event) => event.delegation_id === 'second'),
	).toBe(true);
	expect(updates.map((event) => event.content).join('')).toBe(text);
	expect(updates[0].event_id).not.toBe(updates[1].event_id);
	first.resolve(
		Response.json({ error: 'Local error' }, { status: 500 }),
	);
	await vi.waitFor(() =>
		expect(status).toHaveBeenCalledWith('Local error'),
	);
	expect(send).toHaveBeenLastCalledWith(
		expect.objectContaining({
			delegation_id: 'first',
			content: expect.stringContaining('could not confirm'),
		}),
	);
});

test('speaks a delayed session answer only for the original posted task', async () => {
	const { speech, request, fetch, send, reply } = session();
	fetch.mockResolvedValue(Response.json({ text: 'Message sent.' }));
	request('missing');
	speech(1200, 'Ask the build session.');
	request('build', 1500);
	await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(2));
	reply({ delegation_id: 'missing', text: 'No task was sent.' });
	reply({ delegation_id: 'other', text: 'Unrelated.' });
	reply({ delegation_id: 'build', text: 'Build session: passed.' });
	expect(send).toHaveBeenCalledTimes(3);
	expect(send).toHaveBeenLastCalledWith({
		type: 'session.commentary.append',
		delegation_id: 'build',
		event_id: expect.any(String),
		content: 'Build session: passed.',
	});
});

test('two session replies survive a late receipt in speech and follow-up history', async () => {
	const { speech, request, fetch, send, reply, status } = session();
	const receipt = Promise.withResolvers<Response>();
	fetch
		.mockReturnValueOnce(receipt.promise)
		.mockResolvedValueOnce(Response.json({ text: 'Done.' }));
	speech(200, 'Ask both sessions.');
	request('both');
	reply({ delegation_id: 'both', text: 'Tests: passed.' });
	receipt.resolve(Response.json({ text: 'Queued.' }));
	await new Promise((resolve) => setImmediate(resolve));
	expect(status).toHaveBeenLastCalledWith(
		'Svarness session replied.',
	);
	reply({ delegation_id: 'both', text: 'Build: failed.' });
	expect(
		send.mock.calls.map(([event]) => [
			event.delegation_id,
			event.content,
		]),
	).toEqual([
		['both', 'Tests: passed.'],
		['both', 'Build: failed.'],
	]);
	speech(2000, 'Which failed?');
	request('follow-up', 2500);

	const next = await new Response(
		fetch.mock.calls[1][1]?.body,
	).json();

	expect(next.task).toContain('Tests: passed.\nBuild: failed.');
	expect(next.task).not.toContain('Queued.');
});

test('reads split UTF-8 replies and skips malformed or incomplete events', async () => {
	const reply = vi.fn();
	const first = { delegation_id: 'a', text: 'One 🌻\nTwo.' };
	const second = { delegation_id: 'b', text: 'Next.' };
	const encode = new TextEncoder();

	const body = new ReadableStream<Uint8Array>({
		start(stream) {
			for (const byte of encode.encode(
				`: connected\n\ndata: ${JSON.stringify(first)}\n\n`,
			))
				stream.enqueue(Uint8Array.of(byte));
			stream.enqueue(
				encode.encode(
					[
						'data: not json',
						'data: {"text":"missing id"}',
						'data: {"delegation_id":"a","text":" "}',
						`data: ${JSON.stringify(second)}`,
						`data: ${JSON.stringify(first)}`,
					].join('\n\n'),
				),
			);
			stream.close();
		},
	});

	await read_replies(body, new AbortController().signal, reply);
	expect(reply.mock.calls).toEqual([[first], [second]]);
});

test('disconnect suppresses late answers and further requests', async () => {
	const { speech, request, fetch, controller, send, reply } =
		session();

	const cancel = vi.fn();

	const reading = read_replies(
		new ReadableStream({ cancel }),
		controller.signal,
		reply,
	);

	fetch.mockResolvedValue(Response.json({ text: 'Late' }));
	speech(200, 'Build it.');
	request('one');
	controller.abort();
	reply({ delegation_id: 'one', text: 'After hangup.' });
	request('two');
	await expect(reading).rejects.toBe(controller.signal.reason);
	expect(cancel).toHaveBeenCalledOnce();
	await new Promise((resolve) => setImmediate(resolve));
	expect(fetch).toHaveBeenCalledOnce();
	expect(send).not.toHaveBeenCalled();
});
