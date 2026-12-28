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

	const post = (
		path: string,
		body: { sdp: string } | { task: string; delegation_id: string },
		origin = url.origin,
	) =>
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
	expect(
		(await post('/delegate', { task: 'early', delegation_id: 'a' }))
			.status,
	).toBe(409);
	expect(delegate).not.toHaveBeenCalled();
	expect(
		await (await post('/session', { sdp: 'offer' })).json(),
	).toEqual({ sdp: 'answer' });

	const response = post('/delegate', {
		task: 'test',
		delegation_id: 'b',
	});

	const signal = await started.promise;
	expect(delegate).toHaveBeenCalledWith(
		'test',
		signal,
		expect.anything(),
	);
	await events.body?.cancel();
	await response;
	expect(signal.aborted).toBe(true);
	expect(server.active).toBe(false);
});

test('answers outlive their HTTP request, but never cross into a new call', async () => {
	const routes: Parameters<LiveBackend['delegate']>[2][] = [];

	const { connect, post, server } = await browser({
		exchange: async () => 'answer',
		async delegate(_task, _signal, route) {
			routes.push(route);

			return 'Sent';
		},
	});

	async function start(delegation_id: string) {
		const events = await connect();

		const reader = events
			.body!.pipeThrough(new TextDecoderStream())
			.getReader();

		expect((await reader.read()).value).toBe(': connected\n\n');
		await post('/session', { sdp: 'offer' });

		const receipt = await post('/delegate', {
			task: 'Ask for status',
			delegation_id,
		});

		expect(await receipt.json()).toEqual({ text: 'Sent' });

		return reader;
	}

	const first = await start('first');
	routes[0].deliver('Ready\nnow');
	expect((await first.read()).value).toBe(
		'data: {"delegation_id":"first","text":"Ready\\nnow"}\n\n',
	);
	await first.cancel();
	await expect.poll(() => server.active).toBe(false);
	expect(routes[0].signal.aborted).toBe(true);

	const second = await start('second');
	routes[0].deliver('Stale');
	routes[1].deliver('New');
	expect((await second.read()).value).toBe(
		'data: {"delegation_id":"second","text":"New"}\n\n',
	);
	await second.cancel();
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
	expect(await new Response(options.body).json()).toMatchObject({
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
