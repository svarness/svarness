import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { exchange } from './openai.ts';
import { listen, type LiveBackend } from './server.ts';

async function browser(backend: LiveBackend) {
	const server = await listen(
		backend,
		new URL('../client/', import.meta.url),
	);
	onTestFinished(() => server.stop());
	const url = new URL(server.url);
	const token = new URLSearchParams(url.hash.slice(1)).get('token');
	const headers = { Authorization: `Bearer ${token}` };
	const post = (path: string, body: object, origin = url.origin) =>
		fetch(new URL(path, url), {
			method: 'POST',
			headers: {
				...headers,
				Origin: origin,
				'Content-Type': 'application/json',
			},
			body: JSON.stringify(body),
		});
	return {
		server,
		post,
		url,
		connect: () => fetch(new URL('/events', url), { headers }),
	};
}

test('only a connected local page can negotiate and delegate; hangup interrupts work', async () => {
	const exchange = vi.fn(async () => 'answer');
	const started = Promise.withResolvers<AbortSignal>();
	const delegate = vi.fn(
		async (_task: string, signal: AbortSignal) => {
			started.resolve(signal);
			await new Promise((resolve) =>
				signal.addEventListener('abort', resolve, { once: true }),
			);
			return 'stopped';
		},
	);
	const { post, url, connect, server } = await browser({
		exchange,
		delegate,
	});
	const page = await fetch(url);
	expect(await page.text()).toContain('Svarness Live');
	expect((await fetch(new URL('/events', url))).status).toBe(403);
	const events = await connect();
	expect(events.ok).toBe(true);
	expect(
		(await post('/session', { sdp: 'x' }, 'https://other.example'))
			.status,
	).toBe(403);
	expect((await post('/session', { sdp: '' })).status).toBe(400);
	expect(exchange).not.toHaveBeenCalled();
	expect((await post('/delegate', { task: 'early' })).status).toBe(
		409,
	);
	expect(delegate).not.toHaveBeenCalled();
	expect(
		await (await post('/session', { sdp: 'offer' })).json(),
	).toEqual({ sdp: 'answer' });
	const response = post('/delegate', { task: 'test' });
	const signal = await started.promise;
	expect(delegate).toHaveBeenCalledWith('test', signal);
	await events.body?.cancel();
	await response;
	expect(signal.aborted).toBe(true);
	expect(server.active).toBe(false);
});

test('host shutdown disconnects the browser and cancels a pending exchange', async () => {
	const started = Promise.withResolvers<AbortSignal>();
	const { server, post, connect } = await browser({
		async exchange(_offer, signal) {
			started.resolve(signal);
			await new Promise((resolve) =>
				signal.addEventListener('abort', resolve, { once: true }),
			);
			return 'late answer';
		},
		delegate: vi.fn(),
	});
	const stream = await connect();
	const done = stream.text().catch(() => 'disconnected');
	const request = post('/session', { sdp: 'offer' }).catch(
		() => null,
	);
	const signal = await started.promise;
	server.stop();
	await Promise.all([done, request]);
	expect(signal.aborted).toBe(true);
});

test('OpenAI receives client delegation and the offer; the browser only gets SDP', async () => {
	onTestFinished(() => {
		vi.unstubAllGlobals();
	});
	const send = vi.fn(async (_url: string, _options: RequestInit) =>
		Response.json({
			session: { id: 'private' },
			transport: { sdp: 'answer' },
		}),
	);
	vi.stubGlobal('fetch', send);
	const signal = new AbortController().signal;
	expect(await exchange('test-key', 'offer', signal)).toBe('answer');
	const [url, options] = send.mock.calls[0];
	expect(url).toBe('https://api.openai.com/v1/live/sessions');
	expect(options.headers).toMatchObject({
		Authorization: 'Bearer test-key',
	});
	expect(JSON.parse(String(options.body))).toMatchObject({
		session: {
			model: 'gpt-live-1.2',
			delegation: { type: 'client' },
		},
		transport: { type: 'webrtc', sdp: 'offer' },
	});
	send.mockResolvedValueOnce(
		new Response('sensitive provider error', { status: 401 }),
	);
	await expect(exchange('test-key', 'offer', signal)).rejects.toThrow(
		/HTTP 401/,
	);
});
