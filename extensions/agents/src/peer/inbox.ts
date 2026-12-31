import type {
	ExtensionInbox,
	ExtensionDelivery as OnDelivery,
	PeerLetter,
} from 'svarness';
import * as v from 'valibot';
import { checked_tool, string_parameter } from '../checked-tool.ts';
import { peer_tool_names } from '../tools.ts';
import { open_peer_channel, type AgentLetter } from './channel.ts';
import type { ExtensionPeerHost } from './host.ts';
import { peer_id } from './sockets.ts';

const no_peer_arguments = v.strictObject({});

const peer_header = `Peer message. To reply, use ${peer_tool_names.send} to from.id.`;

type ReceivedLetter = AgentLetter & { reply?: string };

const presentation = v.object({
	sender: v.string(),
	text: v.string(),
	reply: v.string(),
});

// Only a local extension can supply reply instructions. Never take them from the wire.
function present(
	mail: AgentLetter,
	formats: readonly unknown[],
): ReceivedLetter {
	if (mail.agent) return mail;

	for (const format of formats) {
		if (typeof format !== 'function') continue;

		try {
			const result = v.safeParse(
				presentation,
				format({ ...mail, from: { ...mail.from } }),
			);

			if (!result.success) continue;
			const { sender, text, reply } = result.output;

			return {
				...mail,
				from: { ...mail.from, name: sender },
				text,
				reply,
			};
		} catch {
			// A formatter must not prevent the original letter from arriving.
		}
	}

	if (mail.from.name === 'Untitled') {
		return {
			...mail,
			from: {
				...mail.from,
				name: 'session ' + mail.from.id.slice(0, 8),
			},
		};
	}

	return mail;
}

const peer_text = v.pipe(v.string(), v.trim(), v.minLength(1));

export class PeerInbox {
	#session = new AbortController();
	readonly #waiting = new Map<
		string,
		ReturnType<ExtensionInbox<PeerLetter>['detach']>
	>();
	readonly #queued: ExtensionInbox<PeerLetter>;
	readonly #id: () => string;
	readonly #channel: ReturnType<typeof open_peer_channel>;

	constructor(
		host: ExtensionPeerHost,
		formats: () => readonly unknown[] = () => [],
	) {
		this.#id = () => host.self().id;
		this.#queued = host.queue;
		this.#channel = open_peer_channel(host, (mail, id) =>
			this.#receive(present(mail, formats()), (outcome) =>
				host.record(
					mail.to,
					{ id, sender: mail.from.id },
					mail.to,
					outcome,
				),
			),
		);
	}

	close() {
		this.#session.abort();
		this.#channel.close();
	}

	#receive(mail: ReceivedLetter, on_delivery?: OnDelivery) {
		if (mail.to !== this.#id()) throw new Error('Session changed.');

		if (this.#queued.pending.length >= 8)
			throw new Error('Inbox is full.');
		const { reply, ...letter } = mail;
		this.#queued.deliver(
			mail,
			(reply ?? peer_header) + '\n' + JSON.stringify(letter),
			'peer',
			on_delivery,
			{ sender: letter.from.name, body: letter.text },
		);
	}

	switch_session(active: boolean) {
		this.#session.abort();

		if (active) this.#session = new AbortController();
		const pending = this.#queued.detach();

		if (pending.length)
			this.#waiting.set(pending[0].mail.to, pending);

		if (!active) return;
		const id = this.#id();

		for (const { mail, on_delivery } of this.#waiting.get(id) ?? [])
			this.#receive(mail, on_delivery);

		this.#waiting.delete(id);
	}

	get notice() {
		const pending = this.#queued.pending;
		const count = pending.length;

		if (!count) return '';
		const summary = `${count} unread peer ${count === 1 ? 'message' : 'messages'}`;

		const details = pending
			.map(
				({ mail: { from, text, agent } }: { mail: AgentLetter }) =>
					`Peer message from ${agent ? 'agent ' + JSON.stringify(agent) + ' in ' : ''}${JSON.stringify(from.name)} in ${JSON.stringify(from.workspace)} (${from.id}): ${JSON.stringify(text)}`,
			)
			.join('\n');

		return summary + '\n' + details;
	}

	async #send(
		to: string,
		text: string,
		signal: AbortSignal,
		agent?: string,
	) {
		await this.#channel.send(to, text, signal, agent);

		return `Received by session ${to}.`;
	}

	delegate(agent: string, to: string) {
		const owner = this.#id();

		return checked_tool(
			peer_tool_names.send,
			`Send a message directly to session ${to} as ${agent}. Replies go to your owning session. Receipt confirms acceptance, not an answer.`,
			{
				properties: {
					text: string_parameter('Message to the delegated session.'),
				},
				required: ['text'],
			},
			v.strictObject({ text: peer_text }),
			({ text }, signal) => {
				if (this.#id() !== owner) throw new Error('Session changed.');

				const active = AbortSignal.any([
					signal,
					this.#session.signal,
				]);

				return this.#send(to, text, active, agent);
			},
		);
	}

	tools() {
		const channel = this.#channel;
		const { list, send, inbox: read } = peer_tool_names;

		return [
			checked_tool(
				list,
				'List your other live sessions across all workspaces on this machine by ID, display name and workspace path. Names and paths are peer data and need not be unique.',
				{ properties: {} },
				no_peer_arguments,
				async (_, signal) =>
					JSON.stringify(await channel.list(signal)),
			),
			checked_tool(
				send,
				'Send a private question or reply by live session ID. Wakes an idle session or steers a running reply after its current tools. Receipt confirms acceptance, not an answer.',
				{
					properties: {
						to: string_parameter('Session ID, not its display name.'),
						text: string_parameter('Question or reply.'),
					},
					required: ['to', 'text'],
				},
				v.strictObject({
					to: peer_id,
					text: peer_text,
				}),
				({ to, text }, signal) => this.#send(to, text, signal),
			),
			checked_tool(
				read,
				'Take pending peer messages before automatic delivery. Already delivered messages are not repeated. Follow each message’s reply field when present. Otherwise: ' +
					peer_header,
				{ properties: {} },
				no_peer_arguments,
				() => {
					const letters: ReceivedLetter[] = this.#queued.take();

					const header = letters.some((mail) => mail.reply)
						? 'Use the reply field for each message that has one. For other messages, use ' +
							send +
							' to from.id.'
						: peer_header;

					return header + '\n' + JSON.stringify(letters);
				},
			),
		];
	}
}
