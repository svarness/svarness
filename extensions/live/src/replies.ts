import type {
	ExtensionCheckedTool,
	HarnessApi,
	PeerLetter,
} from 'svarness';

const parameters = {
	type: 'object',
	properties: {
		request: {
			type: 'string',
			description: 'Request ID from Svarness Live.',
		},
		text: {
			type: 'string',
			pattern: '\\S',
			description: 'Brief spoken answer.',
		},
	},
	required: ['request', 'text'],
	additionalProperties: false,
} as const;

export type LiveReplies = ReturnType<
	ReturnType<typeof create_replies>['open']
>;

export function create_replies(
	api: Pick<
		HarnessApi,
		'provide' | 'register_tool_source' | 'invalidate'
	>,
) {
	const pending = new Map<
		string,
		{
			host: string;
			to: string;
			answer(text: string): void;
		}
	>();

	const reply: ExtensionCheckedTool<typeof parameters> = {
		name: 'live_reply',
		description:
			'Send the requested answer to a Svarness Live caller. Use only for a message with a Live request ID.',
		inherit: false,
		checked: true,
		parameters,
		async run({ request, text }, signal) {
			signal.throwIfAborted();
			const route = pending.get(request);

			if (!route || route.to !== route.host)
				throw new Error('No pending Live request with that ID.');
			route.answer(text);

			return { text: 'Answer sent to Svarness Live.' };
		},
	};

	api.register_tool_source([reply.name], () =>
		pending.values().some(({ host, to }) => host === to)
			? [reply]
			: [],
	);

	api.provide('agents.peer-format', (mail: PeerLetter) => {
		const [marker] = mail.text.split(/\s/, 1);
		const route = pending.get(marker);

		if (
			!route ||
			route.host === route.to ||
			route.host !== mail.to ||
			route.to !== mail.from.id
		)
			return;
		const text = mail.text.slice(marker.length).trim();

		if (!text) return;
		route.answer(text);

		return {
			sender: mail.from.name,
			text,
			reply:
				'Answer forwarded to Svarness Live. No further reply needed.',
		};
	});

	return {
		open(signal: AbortSignal, deliver: (text: string) => void) {
			return {
				signal,
				request(host: string, to: string) {
					signal.throwIfAborted();
					const id = `live-${crypto.randomUUID()}`;
					const local = host === to;

					function cancel() {
						signal.removeEventListener('abort', cancel);

						if (pending.delete(id) && local) api.invalidate();
					}

					pending.set(id, {
						host,
						to,
						answer(text) {
							signal.throwIfAborted();
							cancel();
							deliver(text);
						},
					});
					signal.addEventListener('abort', cancel, { once: true });

					if (local) api.invalidate();

					return {
						instructions: local
							? `Send a brief spoken answer using ${reply.name} with request "${id}" and your answer in text.`
							: `Send a brief spoken answer using session_send to "${host}". Start text with "${id}" followed by a space and your answer.`,
						cancel,
					};
				},
			};
		},
	};
}
