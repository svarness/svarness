import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { MessageDisplay, PeerLetter } from 'svarness';
import * as v from 'valibot';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { open_peer_channel } from './channel.ts';
import {
	peer_identity,
	peer_letter,
	type ExtensionPeerHost,
} from './host.ts';
import { PeerInbox } from './inbox.ts';
import { peer_sockets } from './sockets.ts';

function peer_host(
	name: string,
	workspace = `/projects/${randomUUID()}`,
) {
	const self = { id: randomUUID(), name, workspace };
	const receipts: Parameters<ExtensionPeerHost['record']>[] = [];

	const host: Omit<ExtensionPeerHost, 'queue'> = {
		helpers: { error_text: String, has_code: () => false },
		self: () => self,
		parse_identity: (value) => v.parse(peer_identity, value),
		parse_letter: (value) => v.parse(peer_letter, value),
		record: (...receipt) => receipts.push(receipt),
	};

	return { self, host, receipts };
}

function participant(name: string, workspace?: string) {
	const { self, host, receipts } = peer_host(name, workspace);
	const received: { mail: PeerLetter; id: string }[] = [];

	const channel = open_peer_channel(host, (mail, id) =>
		received.push({ mail, id }),
	);

	onTestFinished(() => channel.close());

	return { self, host, channel, received, receipts };
}

test('Unix peers discover one another and correlate the accepted letter with its receipt', async () => {
	const sender = participant('ana');
	const receiver = participant('ben', sender.self.workspace);
	const signal = new AbortController().signal;
	const peers = await sender.channel.list(signal);
	expect(
		peers.filter((p) => p.workspace === sender.self.workspace),
	).toEqual([receiver.self]);

	const to = receiver.self.id;
	await sender.channel.send(to, 'hello ben', signal);
	const from = sender.self;
	expect(receiver.received.map(({ mail }) => mail)).toEqual([
		{ from, to, text: 'hello ben' },
	]);
	expect(sender.received).toEqual([]);
	expect(sender.receipts).toEqual([
		[
			from.id,
			{ id: receiver.received[0].id, sender: from.id },
			to,
			'queued',
		],
	]);
});

function queued_peer(formats?: () => readonly unknown[]) {
	const { host, self } = peer_host('review');

	const pending: {
		mail: PeerLetter;
		prompt: string;
		display?: MessageDisplay;
	}[] = [];

	const inbox = new PeerInbox(
		{
			...host,
			queue: {
				pending,
				deliver: (mail, prompt, _source, _receipt, display) =>
					pending.push({ mail, prompt, display }),
				detach: vi.fn(),
				interrupt: vi.fn(),
				take: () => pending.splice(0).map(({ mail }) => mail),
			},
		},
		formats,
	);

	onTestFinished(() => inbox.close());

	return { self, pending, inbox };
}

test('a local peer formatter supplies the displayed name and reply destination without rerouting direct messages', async () => {
	const sender = participant('Untitled');

	const { self, pending, inbox } = queued_peer(() => [
		() => {
			throw new Error('broken');
		},
		(mail: PeerLetter) =>
			mail.text === 'shared'
				? {
						sender: '@reviewer • #release',
						text: 'Ready?',
						reply: 'Reply with post_reply.',
					}
				: undefined,
	]);

	const signal = new AbortController().signal;
	await sender.channel.send(self.id, 'shared', signal);
	await sender.channel.send(self.id, 'private', signal);
	const [header, body] = pending[0].prompt.split('\n');
	expect(header).toBe('Reply with post_reply.');
	expect(pending.map((item) => item.display)).toEqual([
		{ sender: '@reviewer • #release', body: 'Ready?' },
		{
			sender: 'session ' + sender.self.id.slice(0, 8),
			body: 'private',
		},
	]);
	expect(JSON.parse(body)).toMatchObject({
		from: { id: sender.self.id, name: '@reviewer • #release' },
		text: 'Ready?',
	});
	expect(pending[1].prompt).toContain('use session_send to from.id');

	const read = inbox
		.tools()
		.find((tool) => tool.name === 'session_inbox')!;

	const result = await read.run({}, signal);
	const [shared, direct] = JSON.parse(result.text.split('\n')[1]);
	expect(shared.reply).toBe(header);
	expect(direct.reply).toBeUndefined();
	expect(direct.from).toMatchObject({
		id: sender.self.id,
		name: 'session ' + sender.self.id.slice(0, 8),
	});
	expect(direct.text).toBe('private');
	expect(inbox.notice).toBe('');
});

test.each([undefined, 'greeter'])(
	'long session messages preserve the full text, sender and reply address for %s',
	async (agent) => {
		const sender = queued_peer();
		const text = 'Review the change.\n'.repeat(200) + 'Last line.';
		const { self, pending, inbox } = queued_peer();
		const signal = new AbortController().signal;

		const send = agent
			? sender.inbox.delegate(agent, self.id)
			: sender.inbox.tools().find((t) => t.name === 'session_send')!;

		const result = await send.run(
			agent ? { text } : { to: self.id, text },
			signal,
		);

		expect(result.is_error, result.text).toBeFalsy();
		expect(pending[0].display?.body).toBe(text);
		const [header, body] = pending[0].prompt.split('\n');
		expect(header).toBe(
			'Peer message. To reply, use session_send to from.id.',
		);

		const letter = {
			from: sender.self,
			to: self.id,
			text,
			...(agent && { agent }),
		};

		expect(inbox.notice.split('\n')[0]).toBe('1 unread peer message');

		if (agent) expect(inbox.notice).toContain('agent "greeter"');
		expect(JSON.parse(body)).toEqual(letter);

		const read = inbox
			.tools()
			.find((tool) => tool.name === 'session_inbox')!;

		expect(read.description).toContain(header);
		const received = await read.run({}, signal);
		expect(received.text).toBe(
			header + '\n' + JSON.stringify([letter]),
		);
		expect((await read.run({}, signal)).text).toBe(header + '\n[]');
	},
);

test('a successful lookup and even writing a request are not receipts', async () => {
	const sender = participant('sender');

	const target = {
		id: randomUUID(),
		name: 'target',
		workspace: sender.self.workspace,
	};

	const attempts: string[] = [];

	const server = createServer((req, res) => {
		attempts.push(req.method ?? '');

		if (req.method === 'GET') {
			res.writeHead(200).end(JSON.stringify(target));

			return;
		}

		res.writeHead(503).end();
		server.close();
		server.closeAllConnections();
	});

	server.listen(peer_sockets(sender.host).path);
	onTestFinished(() => {
		server.close();
	});
	await once(server, 'listening');

	await expect(
		sender.channel.send(
			target.id,
			'Anyone there?',
			new AbortController().signal,
		),
	).rejects.toThrow('Receipt not confirmed');
	expect(sender.receipts.map((receipt) => receipt[3])).toEqual([
		'unconfirmed',
	]);
	expect(attempts[0]).toBe('GET');
	expect(attempts.filter((method) => method === 'POST')).toHaveLength(
		1,
	);
});

test('cancelling an offered message revokes the token without claiming delivery', async () => {
	const sender = participant('sender');
	const target = { ...sender.self, id: randomUUID() };
	const sockets = peer_sockets(sender.host);
	const controller = new AbortController();
	let offer: { sender: string; token: string } | undefined;

	const server = createServer((req, res) => {
		if (req.method === 'GET') return res.end(JSON.stringify(target));
		let body = '';
		req.setEncoding('utf8');
		req.on('data', (chunk) => {
			body += chunk;
		});
		req.once('end', () => {
			offer = JSON.parse(body);
			controller.abort(new Error('Stopped'));
		});
	});

	server.listen(sockets.path);
	onTestFinished(() => {
		server.close();
		server.closeAllConnections();
	});
	await once(server, 'listening');

	await expect(
		sender.channel.send(target.id, 'hello', controller.signal),
	).rejects.toThrow('Stopped');
	expect(sender.receipts[0][3]).toBe('unconfirmed');
	expect(
		await sockets.get(offer!.sender, offer!.token),
	).toBeUndefined();
});

test('a session change while fetching a token rejects the letter', async () => {
	const receiver = participant('recipient');
	const sockets = peer_sockets(receiver.host);
	const signal = sockets.lifetime.signal;
	const to = receiver.self.id;

	const target = (await sockets.online(signal)).find(
		({ peer }) => peer.id === to,
	)!;

	const token = randomUUID();
	const from = { ...receiver.self, id: randomUUID() };

	const server = createServer((req, res) => {
		if (req.url !== '/' + token) return res.writeHead(404).end();
		receiver.self.id = randomUUID();
		res
			.writeHead(200)
			.end(JSON.stringify({ from, to, text: 'hello' }));
	});

	server.listen(sockets.path);
	onTestFinished(() => {
		server.close();
	});
	await once(server, 'listening');

	expect(await sockets.offer(target.key, token, to, signal)).toBe(
		410,
	);
	expect(receiver.self.id).not.toBe(to);
	expect(receiver.received).toEqual([]);
});
