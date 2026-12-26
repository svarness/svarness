import type { Api, Model, SimpleStreamOptions } from '@svarness/ai';
import {
	max_attachment_bytes,
	type AudioTarget,
	type TurnAudio,
} from '@svarness/domain';
import * as v from 'valibot';
import { ConfigurationError, type RequestAudio } from './protocol.ts';
import { request_reasoning_summary } from './reasoning-summary.ts';

const astra = 'gpt-6.3-astra';

export function supports_audio({ provider, model }: AudioTarget) {
	return (
		model === astra &&
		(provider === 'openai' || provider === 'openai-codex')
	);
}

function checked_wav(wav: Uint8Array) {
	if (
		!(wav instanceof Uint8Array) ||
		wav.byteLength > max_attachment_bytes
	)
		throw new ConfigurationError(
			`Expected WAV bytes up to ${max_attachment_bytes} bytes.`,
		);
	const bytes = Buffer.from(wav);
	const length = bytes.length;

	if (
		length <= 44 ||
		length % 2 ||
		bytes.toString('latin1', 0, 4) !== 'RIFF' ||
		bytes.readUInt32LE(4) !== length - 8 ||
		bytes.toString('latin1', 8, 16) !== 'WAVEfmt ' ||
		bytes.readUInt32LE(16) !== 16 ||
		bytes.readUInt16LE(20) !== 1 ||
		bytes.readUInt16LE(22) !== 1 ||
		bytes.readUInt32LE(24) !== 16_000 ||
		bytes.readUInt32LE(28) !== 32_000 ||
		bytes.readUInt16LE(32) !== 2 ||
		bytes.readUInt16LE(34) !== 16 ||
		bytes.toString('latin1', 36, 40) !== 'data' ||
		bytes.readUInt32LE(40) !== length - 44
	)
		throw new ConfigurationError(
			'Expected a mono 16 kHz 16-bit PCM WAV with a 44-byte header.',
		);

	return bytes.toString('base64');
}

export function prepare_audio(
	wav: Uint8Array,
	target: AudioTarget,
	active: AudioTarget,
): TurnAudio {
	const { provider } = active;

	if (
		!provider ||
		!supports_audio(active) ||
		!supports_audio(target) ||
		provider !== target.provider
	)
		throw new ConfigurationError(
			'Audio requires the active GPT-6.3 Astra model on OpenAI or Codex.',
		);
	const data = checked_wav(wav);

	return { provider, base64: () => data };
}

function check_destination(
	model: Model<Api>,
	audio: RequestAudio,
	active: AudioTarget,
) {
	const { id, provider, api } = model;

	if (
		!supports_audio(active) ||
		active.model !== id ||
		active.provider !== provider ||
		provider !== audio.provider ||
		api !== `${provider}-responses`
	)
		throw new ConfigurationError('The audio destination changed.');
}

const audio_request = v.object({
	model: v.literal(astra),
	input: v.array(v.unknown()),
});

const user_message = v.object({
	role: v.literal('user'),
	content: v.optional(v.unknown()),
});

export function audio_options(
	chosen: Model<Api>,
	audio: RequestAudio,
	active: () => AudioTarget,
): SimpleStreamOptions {
	check_destination(chosen, audio, active());

	return {
		transport: 'sse',
		cacheRetention: 'none',
		onPayload(payload, model) {
			check_destination(model, audio, active());
			const body = request_reasoning_summary(payload) ?? payload;

			const request = v.is(audio_request, body) ? body : undefined;

			const user = request?.input.filter((item) =>
				v.is(user_message, item),
			)[audio.user];

			if (
				!request ||
				!user ||
				!v.is(v.array(v.unknown()), user.content)
			)
				throw new ConfigurationError(
					'Cannot attach audio to this request.',
				);

			const part = {
				type: 'input_audio',
				audio_url: `data:audio/wav;base64,${audio.base64()}`,
			};

			const note = { ...user, content: [...user.content, part] };

			return {
				...request,
				input: request.input.map((item) =>
					item === user ? note : item,
				),
			};
		},
	};
}
