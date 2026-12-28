import type {
	ExtensionCheckedTool,
	ExtensionSession,
	ExtensionTool,
} from 'svarness';
import type { LiveReplies } from './replies.ts';

export type LiveSession = Pick<
	ExtensionSession,
	'identity' | 'enqueue' | 'call_tool'
>;

const parameters = {
	type: 'object',
	properties: {
		to: {
			type: 'string',
			description: 'Exact session ID from live_sessions.',
		},
		text: {
			type: 'string',
			pattern: '\\S',
			description: 'The message the caller asked to send.',
		},
		request_reply: {
			type: 'boolean',
			description:
				'Set true when the caller asks the session for an answer. Omit for one-way messages.',
		},
	},
	required: ['to', 'text'],
	additionalProperties: false,
} as const;

// Only the child handling this voice request gets the bridge. The parent
// owns the session queue; Agents owns peer discovery and delivery.
export function session_tools(
	session: LiveSession,
	replies?: LiveReplies,
): ExtensionTool[] {
	const list: ExtensionTool = {
		name: 'live_sessions',
		description:
			'List the session hosting this call and other open Svarness sessions. Names and paths are not unique. Ask the caller if the destination is ambiguous.',
		checked: true,
		parameters: {
			type: 'object',
			properties: {},
			additionalProperties: false,
		},
		async run(_, signal) {
			signal.throwIfAborted();
			const current = JSON.stringify(session.identity());
			let others: string;

			try {
				others = await session.call_tool(
					'session_list',
					{},
					{ structured: true },
				);
			} catch (error) {
				signal.throwIfAborted();
				others = `Peer discovery unavailable: ${error instanceof Error ? error.message : String(error)}`;
			}

			return {
				text: `Hosting session: ${current}\nOther sessions (requires Agents): ${others}`,
			};
		},
	};

	const send: ExtensionCheckedTool<typeof parameters> = {
		name: 'live_send',
		description:
			'Send a message only when the caller asks. Queue it in the hosting session or send to another open session via Agents. Use request_reply for questions. Only confirm sending; the answer reaches Live separately. Do not wait or poll.',
		checked: true,
		parameters,
		async run({ to, text, request_reply }, signal) {
			signal.throwIfAborted();
			const host = session.identity().id;

			if (request_reply && !replies)
				throw new Error('Live replies are unavailable.');

			const request = request_reply
				? replies?.request(host, to)
				: undefined;

			const message = request
				? `${text}\n\n${request.instructions}`
				: text;

			try {
				if (to !== host) {
					const receipt = await session.call_tool('session_send', {
						to,
						text: message,
					});

					signal.throwIfAborted();
					replies?.signal.throwIfAborted();

					return { text: receipt };
				}

				session.enqueue(
					`Message from Svarness Live (voice transcript): ${message}`,
					request
						? (outcome) => {
								if (outcome === 'failed') request.cancel();
							}
						: undefined,
					{ sender: 'Svarness Live', body: text },
				);

				return {
					text: 'Queued in the hosting session. No reply received yet.',
				};
			} catch (error) {
				request?.cancel();
				throw error;
			}
		},
	};

	return [list, send];
}
