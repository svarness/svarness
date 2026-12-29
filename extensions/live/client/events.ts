import * as v from 'valibot';

const transcript = v.object({
	type: v.picklist([
		'session.input_transcript.delta',
		'session.output_transcript.delta',
	]),
	delta: v.string(),
	start_ms: v.optional(v.number()),
	end_ms: v.optional(v.number()),
});

const live_event = v.variant('type', [
	transcript,
	v.object({
		type: v.picklist(['session.started', 'session.closed']),
	}),
	v.object({
		type: v.literal('session.delegation.created'),
		delegation: v.object({ id: v.string(), target: v.string() }),
		offset_ms: v.optional(v.number()),
	}),
	v.object({
		type: v.picklist([
			'session.input_audio.muted',
			'session.input_audio.unmuted',
		]),
		client_event_id: v.string(),
	}),
	v.object({
		type: v.literal('error'),
		error: v.optional(
			v.object({ client_event_id: v.nullish(v.string()) }),
		),
	}),
]);

export type LiveEvent = v.InferOutput<typeof live_event>;

export type TranscriptDelta = v.InferOutput<typeof transcript>;

export function parse_event(data: string): LiveEvent | undefined {
	const result = v.safeParse(live_event, JSON.parse(data));

	if (result.success) return result.output;
}

const nonblank = v.pipe(v.string(), v.regex(/\S/));

const session_reply = v.pipe(
	v.string(),
	v.parseJson(),
	v.object({ delegation_id: nonblank, text: nonblank }),
);

export type SessionReply = v.InferOutput<typeof session_reply>;

// The local host writes one data line per reply, plus a connection comment.
export function read_replies(
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	reply: (event: SessionReply) => void,
) {
	return read_events(body, signal, (data) => {
		const parsed = v.safeParse(session_reply, data);

		if (parsed.success) reply(parsed.output);
	});
}

export function read_events(
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	receive: (data: string) => void,
) {
	const decoder = new TextDecoder();
	let pending = '';

	return body.pipeTo(
		new WritableStream<Uint8Array>({
			write(chunk) {
				pending += decoder.decode(chunk, { stream: true });
				const frames = pending.split(/\r?\n\r?\n/);
				pending = frames.pop()!;

				for (const frame of frames) {
					if (!frame.startsWith('data:')) continue;
					receive(frame.slice(5));
				}
			},
		}),
		{ signal },
	);
}

export type ClientEvent =
	| { type: 'session.close' }
	| {
			type: 'session.input_audio.mute' | 'session.input_audio.unmute';
			event_id: string;
	  }
	| {
			type: 'session.thinking.append';
			event_id: string;
			delegation_id: null;
			content: string;
	  }
	| {
			type: 'session.commentary.append';
			event_id: string;
			delegation_id: string;
			content: string;
	  };
