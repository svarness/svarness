import * as v from 'valibot';
import type {
	ClientEvent,
	LiveEvent,
	SessionReply,
} from './events.ts';
import { append_speech, type Caption } from './transcript.ts';

const answer_schema = v.object({
	text: v.optional(v.string()),
	error: v.optional(v.string()),
});

type Task = { answer: string; replies?: string[] };

type Options = {
	token: string;
	control?: () => string | undefined;
	send: (event: ClientEvent) => void;
	status: (message: string) => void;
	signal: AbortSignal;
};

// Live accepts 500 tokens per append. UTF-8 bytes give a conservative upper bound.
function* commentary(text: string) {
	const encoder = new TextEncoder();
	const buffer = new Uint8Array(500);

	while (text) {
		const { read } = encoder.encodeInto(text, buffer);
		const space = text.lastIndexOf(' ', read - 1);
		const end = read < text.length && space > 0 ? space + 1 : read;
		yield text.slice(0, end);
		text = text.slice(end);
	}
}

export function create_delegation({
	token,
	control,
	send,
	status,
	signal,
}: Options) {
	const history: Caption[] = [];
	const tasks = new Map<string, Task>();
	let last_offset = -1;
	let untimed = false;

	function prompt(offset?: number) {
		let latest = last_offset;
		let fresh = untimed;
		untimed = false;

		const lines = [
			'Handle the latest user request in this live voice conversation.',
			'Transcripts can be incomplete or corrected. Ask if unclear.',
			'Return a brief spoken answer with verified results.',
		];

		for (const { speaker, parts } of history) {
			let text = '';

			for (const part of parts) {
				if (offset !== undefined && part.start > offset) break;
				latest = Math.max(latest, part.start);

				if (
					speaker === 'You' &&
					part.start > last_offset &&
					/[\p{L}\p{N}]/u.test(part.text)
				)
					fresh = true;
				text += part.text;
			}

			if (text)
				lines.push(
					`${speaker === 'You' ? 'User' : speaker}: ${text}`,
				);
		}

		last_offset = Math.max(last_offset, offset ?? latest);

		if (!fresh) return;

		if (tasks.size) lines.push('Earlier tasks (do not repeat):');

		for (const { answer, replies } of tasks.values()) {
			if (replies?.length) lines.push(...replies);
			else lines.push(answer);
		}

		return lines.join('\n');
	}

	function speak(id: string, text: string) {
		for (const content of commentary(text)) {
			send({
				type: 'session.commentary.append',
				event_id: crypto.randomUUID(),
				delegation_id: id,
				content,
			});
		}
	}

	function reply({ delegation_id, text }: SessionReply) {
		const replies = tasks.get(delegation_id)?.replies;

		if (signal.aborted || !replies) return;
		replies.push(text);
		status('Svarness session replied.');
		speak(delegation_id, text);
	}

	async function run(id: string, task?: string) {
		if (!task) {
			const answer = 'I missed the request. Could you repeat it?';
			tasks.set(id, { answer });

			return speak(id, answer);
		}

		// A session can answer before the agent returns its delivery receipt.
		const replies: string[] = [];
		const entry = { answer: 'Task in progress.', replies };
		tasks.set(id, entry);
		status('Svarness agent working…');

		try {
			const response = await fetch('/delegate', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({
					delegation_id: id,
					task,
					control: control?.(),
				}),
				signal,
			});

			const data = v.parse(answer_schema, await response.json());

			if (!response.ok || !data.text)
				throw new Error(data.error || 'No agent answer.');

			if (signal.aborted || replies.length) return;
			entry.answer = data.text;
			status('Svarness agent answered.');
		} catch (error) {
			if (signal.aborted || replies.length) return;
			entry.answer = 'The Svarness agent could not confirm a result.';
			status(error instanceof Error ? error.message : String(error));
		}

		speak(id, entry.answer);
	}

	function receive(event: LiveEvent) {
		if (signal.aborted) return;

		switch (event.type) {
			case 'session.input_transcript.delta':
			case 'session.output_transcript.delta':
				if (
					event.type === 'session.input_transcript.delta' &&
					event.start_ms === undefined &&
					event.delta.trim()
				)
					untimed = true;

				return append_speech(history, event);
			case 'session.delegation.created': {
				const { id, target } = event.delegation;

				if (target !== 'client' || !id || tasks.has(id)) return;

				void run(id, prompt(event.offset_ms)).catch((error) =>
					status(String(error)),
				);
			}
		}
	}

	return { receive, reply };
}
