import type { MessageTransformHandler } from 'svarness';
import type { Attachments, NativeProvider } from '../provider.ts';
import { wav_session } from '../wav.ts';

// https://developers.openai.com/api/docs/guides/audio-understanding#formats-and-limits
const limit_minutes = 20;
export const recording_limit = `${limit_minutes} min max`;

export function recording_time(elapsed_seconds: number) {
	const left = limit_minutes * 60 - elapsed_seconds;

	if (left <= 0) return left === 0 ? 'At limit' : 'Over limit';

	const minutes = String(Math.floor(left / 60)).padStart(2, '0');
	const seconds = String(left % 60).padStart(2, '0');

	return `${minutes}:${seconds} left`;
}

const note = '[Voice note]';
const start = '<transcript>';
const end = '</transcript>';
const prompt = `${note} Before answering or using tools, give my exact words once in ${start}...${end}. Then respond normally.`;

export function voice_transcript(): MessageTransformHandler {
	const pending = new WeakMap<object, string | null>();

	return ({ stream, user, model_text, assistant, final }) => {
		if (model_text !== prompt) return;
		const prefix = pending.get(stream);

		// Only the start of the response can contain a transcript.
		if (prefix === null) return;
		const raw = (prefix ?? '') + assistant;
		const text = raw.trimStart();

		const opened = text.startsWith(start);
		const close = opened ? text.indexOf(end, start.length) : -1;

		if (close !== -1) {
			const answer = text.slice(close + end.length).trimStart();

			// Wait through any separator split across chunks.
			if (answer || final) {
				pending.set(stream, null);

				// The model can transcribe the same audio again after a tool call.
				return {
					user:
						user === note
							? text.slice(start.length, close).trim() || note
							: user,
					assistant: answer,
				};
			}
		}

		if (!final && (opened || start.startsWith(text))) {
			pending.set(stream, raw);

			return { assistant: '' };
		}

		pending.set(stream, null);

		if (prefix) return { assistant: raw };
	};
}

export const native_audio: NativeProvider = {
	id: 'native-audio',
	name: 'Native audio',
	mode: 'native',
	example: 'GPT-6.3 Astra on OpenAI or Codex',
	supports(target): target is Attachments {
		return (
			target?.model === 'gpt-6.3-astra' &&
			(target.provider === 'openai' ||
				target.provider === 'openai-codex')
		);
	},
	open(target) {
		return wav_session((wav) => {
			if (wav.byteLength % 2)
				throw new Error('Incomplete 16-bit audio sample.');

			return target.send(
				note,
				{
					type: 'input_audio',
					audio_url: 'data:audio/wav;base64,' + wav.toBase64(),
				},
				{ model_text: prompt },
			);
		});
	},
};
