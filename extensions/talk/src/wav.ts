import { sample_rate, type SpeechSession } from './provider.ts';

export function wav_session(
	send: (
		audio: Uint8Array<ArrayBuffer>,
		signal: AbortSignal,
	) => Promise<void>,
	on_error?: (message: string) => void,
): SpeechSession {
	const chunks: Uint8Array[] = [];
	const controller = new AbortController();

	return {
		send(pcm) {
			chunks.push(pcm);
		},
		async finish() {
			const pcm = Buffer.concat(chunks);
			chunks.length = 0;

			if (!pcm.byteLength || controller.signal.aborted) return;

			try {
				await send(wav(pcm), controller.signal);
			} catch (error) {
				if (controller.signal.aborted) return;

				if (!on_error) throw error;
				on_error(
					error instanceof Error
						? error.message
						: 'Transcription failed.',
				);
			}
		},
		cancel() {
			chunks.length = 0;
			controller.abort();
		},
	};
}

export function wav(
	pcm: Uint8Array,
	rate = sample_rate,
): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(44 + pcm.byteLength);
	const view = new DataView(out.buffer);

	const ascii = (at: number, text: string) => {
		for (let i = 0; i < text.length; i++)
			view.setUint8(at + i, text.charCodeAt(i));
	};

	ascii(0, 'RIFF');
	view.setUint32(4, 36 + pcm.byteLength, true);
	ascii(8, 'WAVE');
	ascii(12, 'fmt ');
	view.setUint32(16, 16, true);
	view.setUint16(20, 1, true);
	view.setUint16(22, 1, true);
	view.setUint32(24, rate, true);
	view.setUint32(28, rate * 2, true);
	view.setUint16(32, 2, true);
	view.setUint16(34, 16, true);
	ascii(36, 'data');
	view.setUint32(40, pcm.byteLength, true);
	out.set(pcm, 44);

	return out;
}
