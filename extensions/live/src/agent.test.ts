import type { ChildSpec, ExtensionTool, HarnessApi } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { delegate } from './agent.ts';
import { create_replies } from './replies.ts';

test('independent children inherit the model, stop on abort and drain on completion', async () => {
	const children: ChildSpec[] = [];
	const turn = Promise.withResolvers<void>();
	const closing = Promise.withResolvers<void>();
	const stop = vi.fn(turn.resolve);
	const finish = vi.fn();

	const scope = {
		children,
		create(spec: ChildSpec) {
			children.push(spec);

			const first = children.length === 1;

			return {
				run: () => (first ? turn.promise : Promise.resolve()),
				stop,
				finish,
				status: 'done' as const,
				finished: first,
				report: { text: 'Done' },
				closed: first ? turn.promise : closing.promise,
			};
		},
	};

	const api = { conversations: () => scope };
	const first = new AbortController();
	const second = new AbortController();
	const interrupted = delegate(api, 'Check', first.signal);
	const delivered = vi.fn((text: string) => text);

	const answer = delegate(api, 'Explain', second.signal).then(
		delivered,
	);

	first.abort();
	await expect(interrupted).rejects.toThrow(/abort/i);
	expect(stop).toHaveBeenCalledOnce();
	expect(finish).toHaveBeenCalledOnce();
	expect(
		children.map((child) => child.task.split('\n').at(-1)),
	).toEqual(['Check', 'Explain']);
	expect(children[0].name).not.toBe(children[1].name);
	expect(children[0].model).toBeUndefined();
	expect(children[0].inherit_tool?.('desktop_click')).toBe(false);
	expect(children[0].inherit_tool?.('session_send')).toBe(true);
	expect(delivered).not.toHaveBeenCalled();
	closing.resolve();
	await expect(answer).resolves.toBe('Done');
	await expect(delegate(api, 'Skip', first.signal)).rejects.toThrow(
		/abort/i,
	);
	expect(children).toHaveLength(2);
});

test('a Live child can distinguish its host from a peer with the same name', async () => {
	const host = { id: 'host', name: 'Code review', workspace: '/a' };
	const peer = { id: 'peer', name: host.name, workspace: '/b' };
	const enqueue = vi.fn();

	const call_tool = vi
		.fn()
		.mockResolvedValueOnce(JSON.stringify([peer]))
		.mockResolvedValueOnce('Received by session peer.');

	const session = { identity: () => host, enqueue, call_tool };
	const http = new AbortController();
	const { signal } = http;
	const call = new AbortController();
	const deliver = vi.fn();

	const register_tool_source =
		vi.fn<HarnessApi['register_tool_source']>();

	const replies = create_replies({
		provide: vi.fn(),
		register_tool_source,
		invalidate: vi.fn(),
	});

	const scope = {
		children: [],
		create(_spec: ChildSpec, tools: readonly ExtensionTool[]) {
			return {
				async run() {
					const list = tools.find(
						(tool) => tool.name === 'live_sessions',
					)!;

					const send = tools.find(
						(tool) => tool.name === 'live_send',
					)!;

					const roster = await list.run({}, signal);
					expect(roster.text).toContain(JSON.stringify(host));
					expect(roster.text).toContain(JSON.stringify(peer));

					const queued = await send.run(
						{ to: host.id, text: 'Check the diff' },
						signal,
					);

					expect(queued.text).toContain('Queued');

					const receipt = await send.run(
						{ to: peer.id, text: 'Report status' },
						signal,
					);

					expect(receipt.text).toBe('Received by session peer.');
					await send.run(
						{
							to: host.id,
							text: 'What changed?',
							request_reply: true,
						},
						signal,
					);
				},
				stop: vi.fn(),
				finish: vi.fn(),
				finished: true,
				closed: Promise.resolve(),
				status: 'done' as const,
				report: { text: 'Messages sent.' },
			};
		},
	};

	await delegate(
		{ conversations: () => scope },
		'Contact the two sessions.',
		signal,
		session,
		replies.open(call.signal, deliver),
	);
	http.abort();
	expect(enqueue).toHaveBeenCalledTimes(2);
	expect(enqueue).toHaveBeenNthCalledWith(
		1,
		expect.stringContaining('Check the diff'),
		undefined,
		{ sender: 'Svarness Live', body: 'Check the diff' },
	);
	expect(call_tool.mock.calls).toEqual([
		['session_list', {}, { structured: true }],
		['session_send', { to: peer.id, text: 'Report status' }],
	]);
	expect(deliver).not.toHaveBeenCalled();
	const prompt: string = enqueue.mock.calls[1][0];

	const [, request] = prompt.match(
		/live_reply with request "([^"]+)"/,
	)!;

	const [, read] = register_tool_source.mock.calls[0];
	const [reply] = read();
	expect(reply).toMatchObject({ name: 'live_reply', inherit: false });
	await reply.run(
		{ request, text: 'The index changed.' },
		call.signal,
	);
	expect(deliver).toHaveBeenCalledExactlyOnceWith(
		'The index changed.',
	);
	expect(read()).toEqual([]);
});
