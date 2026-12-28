import { hash, randomUUID } from 'node:crypto';
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from 'node:http';
import type {
	ExtensionJson,
	ExtensionJsonObject,
	MailOutcome,
	PeerLetter,
	SessionPeer,
} from 'svarness';
import * as v from 'valibot';
import { name_schema } from '../tools.ts';
import type { ExtensionPeerHost } from './host.ts';
import { peer_id, peer_sockets } from './sockets.ts';

const offer = v.strictObject({
	sender: peer_id,
	token: peer_id,
	to: peer_id,
});

const max_offer_bytes = 512;

function receipt_status(res: ServerResponse, status: number) {
	res.writeHead(status).end();
}

function receipt_json(
	res: ServerResponse,
	body: PeerLetter | SessionPeer,
) {
	res
		.writeHead(200, { 'content-type': 'application/json' })
		.end(JSON.stringify(body));
}

async function read_json(req: IncomingMessage) {
	const chunks: Buffer[] = [];
	let size = 0;

	for await (const chunk of req) {
		size += chunk.length;

		if (size > max_offer_bytes) return undefined;
		chunks.push(chunk);
	}

	return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function serve_unix(
	path: string,
	handle: (
		req: IncomingMessage,
		res: ServerResponse,
	) => Promise<void>,
) {
	const server = createServer((req, res) => {
		void handle(req, res).catch(() => receipt_status(res, 400));
	});

	server.on('error', () => {});
	server.listen(path);

	return server;
}

// Correlate both sides without recording the token that retrieves the letter.
const message_id = (token: string) => hash('sha256', token);

async function peer_target(
	{ online }: ReturnType<typeof peer_sockets>,
	{ from, to }: PeerLetter,
	signal: AbortSignal,
) {
	const targets = (await online(signal)).filter(
		({ peer }) => peer.id === to,
	);

	if (!targets.length) throw new Error('Recipient is not online.');

	if (targets.length !== 1 || to === from.id)
		throw new Error('This session ID is open more than once.');

	return targets[0].key;
}

type PeerChannel = {
	list(signal: AbortSignal): Promise<SessionPeer[]>;
	send(
		to: string,
		text: string,
		signal: AbortSignal,
		agent?: string,
	): Promise<void>;
	close(): void;
};

type PeerHost = Omit<ExtensionPeerHost, 'queue'>;

export type AgentLetter = PeerLetter & { agent?: string };

type Receive = (mail: AgentLetter, id: string) => void;

function addressed_letter(
	value: ExtensionJson,
): value is ExtensionJsonObject & { agent: ExtensionJson } {
	return v.is(v.object({ agent: v.unknown() }), value);
}

function parse_mail(
	host: PeerHost,
	value: ExtensionJson,
): AgentLetter {
	if (addressed_letter(value)) {
		const { agent, ...letter } = value;

		return {
			...host.parse_letter(letter),
			agent: v.parse(name_schema, agent),
		};
	}

	return host.parse_letter(value);
}

export function open_peer_channel(
	host: PeerHost,
	receive: Receive,
): PeerChannel {
	try {
		return connect(host, receive);
	} catch (error) {
		const unavailable = async () => {
			throw new Error(
				`Session messaging unavailable: ${host.helpers.error_text(error)}`,
			);
		};

		return { list: unavailable, send: unavailable, close() {} };
	}
}

function connect(host: PeerHost, receive: Receive): PeerChannel {
	const sockets = peer_sockets(host);
	const { instance, path, online, get, lifetime } = sockets;
	const outbox = new Map<string, AgentLetter>();

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const route = new URL(req.url ?? '/', 'http://localhost')
			.pathname;

		if (lifetime.signal.aborted) return receipt_status(res, 410);

		if (req.method === 'GET') {
			if (route === '/') return receipt_json(res, host.self());
			const mail = outbox.get(route.slice(1));

			return mail
				? receipt_json(res, mail)
				: receipt_status(res, 404);
		}

		if (req.method !== 'POST' || route !== '/')
			return receipt_status(res, 404);

		const body = await read_json(req);

		const { sender, to, token } = v.parse(offer, body);

		if (to !== host.self().id || sender === instance)
			return receipt_status(res, 410);
		const response = await get(sender, token);

		if (response === undefined) return receipt_status(res, 410);
		const mail = parse_mail(host, response);

		if (
			lifetime.signal.aborted ||
			mail.to !== to ||
			to !== host.self().id
		)
			return receipt_status(res, 410);
		receive(mail, message_id(token));

		return receipt_status(res, 204);
	}

	const server = serve_unix(path, handle);

	return {
		async list(signal) {
			const peers = await online(
				AbortSignal.any([lifetime.signal, signal]),
			);

			return peers.map(({ peer }) => peer);
		},
		async send(to, text, signal, agent) {
			const mail = host.parse_letter({ from: host.self(), to, text });
			const token = randomUUID();
			const active = AbortSignal.any([lifetime.signal, signal]);
			let outcome: MailOutcome = 'failed';

			try {
				const target = await peer_target(sockets, mail, active);
				outbox.set(token, agent ? { ...mail, agent } : mail);
				outcome = 'unconfirmed';

				const status = await sockets
					.offer(target, token, to, active)
					.catch(() => undefined);

				if (status === 204) {
					outcome = 'queued';

					return;
				}

				if (status === 410 || status === 400) outcome = 'failed';
				active.throwIfAborted();
				throw new Error(
					'Receipt not confirmed; the recipient may have disconnected or its inbox may be full.',
				);
			} finally {
				outbox.delete(token);
				const sender = mail.from.id;
				host.record(
					sender,
					{ id: message_id(token), sender },
					to,
					outcome,
				);
			}
		},
		close() {
			lifetime.abort();
			outbox.clear();
			server.close();
			server.closeAllConnections();
		},
	};
}
