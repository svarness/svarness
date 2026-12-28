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

			return target.send('[Voice note]', {
				type: 'input_audio',
				audio_url: 'data:audio/wav;base64,' + wav.toBase64(),
			});
		});
	},
};
