import { append_speech, type Caption } from './transcript.ts';

type LiveEvent = Record<string, unknown>;
type Options = {
	token: string;
	send: (event: LiveEvent) => void;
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
	send,
	status,
	signal,
}: Options) {
	const history: Caption[] = [];
	const tasks = new Map<string, string>();
	let last_offset = -1;

	function prompt(offset?: number) {
		let latest = last_offset;
		let fresh = false;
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
		if (tasks.size)
			lines.push('Earlier tasks (do not repeat):', ...tasks.values());
		return lines.join('\n');
	}

	async function answer(id: string, task: string) {
		tasks.set(id, 'Task in progress.');
		status('Svarness agent working…');
		try {
			const response = await fetch('/delegate', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${token}`,
					'Content-Type': 'application/json',
				},
				body: JSON.stringify({ task }),
				signal,
			});
			const data: { text?: string; error?: string } =
				await response.json();
			if (!response.ok || !data.text)
				throw new Error(data.error || 'No agent answer.');
			if (!signal.aborted) status('Svarness agent answered.');
			return data.text;
		} catch (error) {
			if (signal.aborted) return;
			status(error instanceof Error ? error.message : String(error));
			return 'The Svarness agent could not confirm a result.';
		}
	}

	async function run(id: string, task?: string) {
		const text = task
			? await answer(id, task)
			: 'I missed the request. Could you repeat it?';
		if (signal.aborted || !text) return;
		tasks.set(id, text);
		for (const content of commentary(text)) {
			send({
				type: 'session.commentary.append',
				event_id: crypto.randomUUID(),
				delegation_id: id,
				content,
			});
		}
	}

	return (event: LiveEvent) => {
		if (signal.aborted) return;
		switch (event.type) {
			case 'session.input_transcript.delta':
				return append_speech(history, 'You', event);
			case 'session.output_transcript.delta':
				return append_speech(history, 'GPT-Live', event);
			case 'session.delegation.created': {
				const request = event.delegation as {
					target?: unknown;
					id?: unknown;
				};
				if (request?.target !== 'client') return;
				const { id } = request;
				if (typeof id !== 'string' || !id || tasks.has(id)) return;
				const offset =
					typeof event.offset_ms === 'number'
						? event.offset_ms
						: undefined;
				void run(id, prompt(offset)).catch((error) =>
					status(String(error)),
				);
			}
		}
	};
}
