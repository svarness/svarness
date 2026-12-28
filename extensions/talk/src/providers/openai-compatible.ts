import * as v from 'valibot';
import { destination, type SpeechProvider } from '../provider.ts';
import { wav_session } from '../wav.ts';

const result_schema = v.object({ text: v.string() });

function transcriptions_url(endpoint: string) {
	return endpoint.replace(/\/+$/, '') + '/audio/transcriptions';
}

export const openai_compatible: SpeechProvider = {
	mode: 'dictation',
	id: 'openai-compatible',
	name: 'OpenAI-compatible',
	streams: false,
	key: 'optional',
	defaults: {
		endpoint: 'https://api.openai.com/v1',
		model: 'whisper-1',
	},
	env_keys: (endpoint) =>
		destination(endpoint) === 'api.openai.com'
			? ['OPENAI_API_KEY']
			: [],
	open(config, on) {
		return wav_session(async (audio, signal) => {
			const form = new FormData();
			form.set(
				'file',
				new Blob([audio], { type: 'audio/wav' }),
				'speech.wav',
			);
			form.set('model', config.model);
			form.set('response_format', 'json');

			const response = await fetch(
				transcriptions_url(config.endpoint),
				{
					method: 'POST',
					body: form,
					signal,
					headers: config.key
						? { authorization: `Bearer ${config.key}` }
						: {},
				},
			);

			if (!response.ok)
				throw new Error(
					`${destination(config.endpoint)} answered ${response.status} ${response.statusText}.`,
				);
			const body = v.safeParse(result_schema, await response.json());

			if (!body.success)
				throw new Error(
					`${destination(config.endpoint)} sent no transcript.`,
				);
			on.transcript({ text: body.output.text.trim(), final: true });
		}, on.error.bind(on));
	},
};
