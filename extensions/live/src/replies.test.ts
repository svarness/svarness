import type { HarnessApi, PeerLetter } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import { create_replies } from './replies.ts';
import { session_tools } from './sessions.ts';

const host = { id: 'host', name: 'Review', workspace: '/a' };
const peer = { id: 'peer', name: 'Review', workspace: '/b' };

function setup() {
	const provide = vi.fn();

	const register_tool_source =
		vi.fn<HarnessApi['register_tool_source']>();

	const router = create_replies({
		provide,
		register_tool_source,
		invalidate: vi.fn(),
	});

	const [key, format] = provide.mock.calls[0];
	expect(key).toBe('agents.peer-format');
	const [, read] = register_tool_source.mock.calls[0];

	const call_tool = vi
		.fn()
		.mockResolvedValue('Received by session peer.');

	const enqueue = vi.fn();
	const session = { identity: () => host, enqueue, call_tool };

	function ask(
		call: AbortController,
		deliver: (text: string) => void,
		to = peer.id,
	) {
		const replies = router.open(call.signal, deliver);

		const send = session_tools(session, replies).find(
			(tool) => tool.name === 'live_send',
		)!;

		return send.run(
			{ to, text: 'Status?', request_reply: true },
			new AbortController().signal,
		);
	}

	function marker(index: number) {
		const [name, input] = call_tool.mock.calls[index];
		expect(name).toBe('session_send');
		expect(input.to).toBe(peer.id);
		const message: string = input.text;
		expect(message).toContain(`session_send to "${host.id}"`);

		return message.match(/live-[\da-f-]+/)![0];
	}

	function receive(text: string, from = peer, to = host.id) {
		const letter: PeerLetter = { from, to, text };

		return format(letter);
	}

	return { ask, marker, receive, read, call_tool, enqueue };
}

test('concurrent answers from the same peer reach only their requesting delegation and stay visible in the inbox', async () => {
	const { ask, marker, receive, read } = setup();
	const call = new AbortController();
	const first = vi.fn();
	const second = vi.fn();
	await Promise.all([ask(call, first), ask(call, second)]);
	expect(read()).toEqual([]);
	const a = marker(0);
	const b = marker(1);
	expect(receive('Ordinary conversation')).toBeUndefined();
	expect(receive(`quoted ${a} reply`)).toBeUndefined();
	expect(
		receive(`${a} reply`, { ...peer, id: 'other' }),
	).toBeUndefined();
	expect(receive(`${a} reply`, peer, 'elsewhere')).toBeUndefined();
	expect(receive(`${a} `)).toBeUndefined();
	expect(receive(`${b} Second answer`)).toMatchObject({
		sender: peer.name,
		text: 'Second answer',
	});
	expect(second).toHaveBeenCalledExactlyOnceWith('Second answer');
	expect(first).not.toHaveBeenCalled();
	receive(`${a} First answer`);
	expect(receive(`${a} duplicate`)).toBeUndefined();
	expect(first).toHaveBeenCalledExactlyOnceWith('First answer');
});

test('disconnect retires old host tools and peer markers, even after reconnect', async () => {
	const { ask, marker, receive, read, enqueue } = setup();
	const call = new AbortController();
	const old = vi.fn();
	await ask(call, old, host.id);
	await ask(call, old);
	const [tool] = read();
	const prompt: string = enqueue.mock.calls[0][0];
	const request = prompt.match(/live-[\da-f-]+/)![0];
	call.abort();
	expect(read()).toEqual([]);
	const next = new AbortController();
	const deliver = vi.fn();
	await ask(next, deliver);
	await expect(
		tool.run({ request, text: 'Late answer' }, next.signal),
	).rejects.toThrow(/pending/);
	expect(receive(`${marker(0)} Late answer`)).toBeUndefined();
	receive(`${marker(1)} New answer`);
	expect(old).not.toHaveBeenCalled();
	expect(deliver).toHaveBeenCalledExactlyOnceWith('New answer');
});

test('failed sends and receipts arriving after disconnect do not leave a reply route', async () => {
	const { ask, marker, receive, call_tool } = setup();
	const call = new AbortController();
	const deliver = vi.fn();
	call_tool.mockRejectedValueOnce(new Error('Delivery failed'));
	await expect(ask(call, deliver)).rejects.toThrow('Delivery failed');
	expect(receive(`${marker(0)} Answer`)).toBeUndefined();
	const receipt = ask(call, deliver);
	call.abort();
	await expect(receipt).rejects.toThrow(/abort/i);
	expect(deliver).not.toHaveBeenCalled();
});
