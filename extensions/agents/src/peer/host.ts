import type {
	ExtensionInbox,
	ExtensionJson,
	HarnessApi,
	MailOutcome,
	PeerLetter,
	SessionPeer,
} from 'svarness';
import * as v from 'valibot';
import { peer_id } from './sockets.ts';

export type ExtensionPeerHost = {
	helpers: Pick<HarnessApi['helpers'], 'error_text' | 'has_code'>;
	self(): SessionPeer;
	queue: ExtensionInbox<PeerLetter>;
	parse_identity(value: ExtensionJson): SessionPeer;
	parse_letter(value: ExtensionJson): PeerLetter;
	record(
		local: string,
		post: { id: string; sender: string },
		recipient: string,
		outcome: MailOutcome,
	): void;
};

export const peer_identity = v.strictObject({
	id: peer_id,
	name: v.pipe(v.string(), v.maxLength(200)),
	workspace: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
});

export const peer_letter = v.strictObject({
	from: peer_identity,
	to: peer_id,
	text: v.pipe(
		v.string(),
		v.minLength(1),
		v.check((text) => {
			for (const char of text) {
				const code = char.charCodeAt(0);

				if (code === 127 || (code < 32 && !'\t\n\f\r'.includes(char)))
					return false;
			}

			return true;
		}),
	),
});
