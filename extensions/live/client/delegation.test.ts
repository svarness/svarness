import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { create_delegation } from './delegation.ts';

function session() {
	const controller = new AbortController();
	const fetch = vi.fn<typeof globalThis.fetch>();
	vi.stubGlobal('fetch', fetch);
	onTestFinished(() => void vi.unstubAllGlobals());
	const send = vi.fn();
	const status = vi.fn();
	const receive = create_delegation({
		token: 'local',
		send,
		status,
		signal: controller.signal,
	});
	const speech = (
		start_ms: number,
		delta: string,
		speaker = 'input',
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
			delegation: { type: 'delegation', id, target },
		});
	return {
		controller,
		fetch,
		send,
		status,
		receive,
		speech,
		request,
	};
}

test('only client delegations post a transcript and speak the matching answer', async () => {
	const { receive, speech, request, fetch, send, controller } =
		session();
	fetch.mockResolvedValue(
		Response.json({ text: 'All tests passed.' }),
	);
	speech(900, ' tests.');
	speech(500, 'Run the');
	speech(100, 'Which check?', 'output');
	speech(1200, 'Later question');
	receive({
		type: 'session.output_audio.delta',
		delta: 'encoded audio',
	});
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
	expect(JSON.parse(String(init?.body))).toEqual({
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

test('disconnect suppresses late answers and further requests', async () => {
	const { speech, request, fetch, controller, send } = session();
	fetch.mockResolvedValue(Response.json({ text: 'Late' }));
	speech(200, 'Build it.');
	request('one');
	controller.abort();
	request('two');
	await new Promise((resolve) => setImmediate(resolve));
	expect(fetch).toHaveBeenCalledOnce();
	expect(send).not.toHaveBeenCalled();
});
