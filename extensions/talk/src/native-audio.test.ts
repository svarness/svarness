import type { ExtensionToggle } from 'svarness';
import * as v from 'valibot';
import {
	assert,
	expect,
	onTestFinished,
	test,
	vi,
} from 'vite-plus/test';
import { TalkInput } from './dictation.ts';
import type { Attachments } from './provider.ts';
import {
	native_audio,
	voice_transcript,
} from './providers/native-audio.ts';
import { talk_report, talk_settings } from './settings.ts';
import { talk_setup } from './setup.ts';
import { Talk, type TalkContext } from './talk.ts';
import { memory_secrets } from './test/fakes.ts';

function fixture() {
	let saved = '{}';
	let draft = 'unfinished';
	const controller = new AbortController();
	const stop = vi.fn();
	const send = vi.fn<Attachments['send']>(async () => {});
	const notify = vi.fn();
	const panel = vi.fn(async () => 'native-audio');

	const file = {
		path: '/config/talk.json',
		read: () => saved,
		write: (text: string) => {
			saved = text;
		},
		update: (change: (text: string) => string) => {
			saved = change(saved);
		},
	};

	let feed!: (pcm: Uint8Array<ArrayBuffer>) => void;
	const secrets = memory_secrets();

	const talk = new Talk({
		file,
		secrets,
		env: {},
		recorder(on) {
			feed = (pcm) => on.data(pcm);
			on.data(new Uint8Array([1, 2]));
			on.data(new Uint8Array([3, 4]));

			return { stop };
		},
	});

	const ctx = {
		attachments: {
			provider: 'openai-codex',
			model: 'gpt-6.3-astra',
			send,
		},
		signal: controller.signal,
		ui: { panel, notify },
		composer: {
			text: () => draft,
			caret: () => draft.length,
			set: (text: string) => {
				draft = text;
			},
			insert: (text: string) => {
				draft += text;
			},
			meter: () => undefined,
		},
		set_status: vi.fn<(text: string) => void>(),
	} satisfies TalkContext;

	const input = new TalkInput(talk, (error) => {
		assert.instanceOf(error, Error);

		return error.message;
	});

	const key = (
		kind: 'press' | 'repeat' | 'release',
		name = 'space',
	) =>
		input.key(
			{ kind, name, ctrl: false, shift: false, meta: false },
			ctx,
		);

	return {
		talk,
		feed: (pcm: Uint8Array<ArrayBuffer>) => feed(pcm),
		secrets,
		input,
		ctx,
		file,
		panel,
		key,
		send,
		stop,
		controller,
		notify,
	};
}

test('setup, status and F2 share the saved provider without replacing dictation settings', async () => {
	const { talk, ctx, file, panel, secrets } = fixture();
	let rows: readonly ExtensionToggle[] = [];
	onTestFinished(
		talk_settings(talk).subscribe((next) => {
			rows = next;
		}),
	);
	await talk.setup({
		provider: 'deepgram',
		key: 'stored-secret',
		model: 'custom',
	});
	const status = await talk_setup(talk, ctx);
	expect(panel).toHaveBeenCalledTimes(1);
	expect(status).toMatchObject({
		summary: expect.any(String),
		sections: [
			{
				rows: [
					{ value: 'ready' },
					{ value: 'openai-codex/gpt-6.3-astra' },
				],
			},
			{ text: expect.stringContaining('OpenAI: 20 min max') },
		],
	});
	expect(new Talk({ file, secrets }).status().mode).toBe('native');
	expect(
		rows.filter((row) => row.value === 'On').map((row) => row.key),
	).toEqual(['native-audio']);
	expect(JSON.stringify(rows)).not.toContain('stored-secret');
	await rows.find((row) => row.key === 'deepgram')!.toggle();
	expect(talk.status()).toMatchObject({
		mode: 'dictation',
		model: 'custom',
		key_source: 'stored',
	});
	await rows.find((row) => row.key === 'deepgram')!.toggle();
	expect(talk.status().enabled).toBe(false);
});

test('holding Space sends one WAV on release without sending or replacing the draft', async () => {
	const { talk, ctx, key, send, stop } = fixture();
	await talk.setup({ provider: 'native-audio' });
	const now = vi.spyOn(Date, 'now').mockReturnValue(0);
	onTestFinished(() => {
		now.mockRestore();
	});
	expect(key('press')).toBe(false);
	ctx.composer.set('unfinished ');
	now.mockReturnValue(400);
	expect(key('repeat')).toBe(true);
	expect(send).not.toHaveBeenCalled();
	expect(key('release')).toBe(true);
	expect(stop).toHaveBeenCalledTimes(1);
	expect(ctx.composer.text()).toBe('unfinished');
	expect(send).toHaveBeenCalledExactlyOnceWith(
		'[Voice note]',
		{
			type: 'input_audio',
			audio_url: expect.stringMatching(/^data:audio\/wav;base64,/),
		},
		{
			model_text: expect.stringContaining(
				'<transcript>...</transcript>',
			),
		},
	);
	const url = v.parse(v.string(), send.mock.calls[0][1].audio_url);
	const wav = Buffer.from(url.split(',')[1], 'base64');
	expect(wav.toString('ascii', 0, 4)).toBe('RIFF');
	expect(wav.readUInt32LE(24)).toBe(16_000);
	expect([...wav.subarray(44)]).toEqual([1, 2, 3, 4]);
});

async function voice_message() {
	const { ctx, send } = fixture();
	const recording = native_audio.open(ctx.attachments);
	recording.send(Uint8Array.of(1, 2));
	await recording.finish();
	const [user, , options] = send.mock.calls[0];

	return { user, ...options };
}

test('only the transcript prefix is withheld, including split tags and whitespace', async () => {
	const transform = voice_transcript();
	const message = await voice_message();
	const stream = {};

	const chunk = (assistant: string) =>
		transform({ ...message, stream, assistant, final: false });

	for (const part of [
		' \n<trans',
		'cript>What is\n2 + 2?</tra',
		'nscript>',
		'\n\n',
	])
		expect(chunk(part)).toEqual({ assistant: '' });

	expect(chunk('It is')).toEqual({
		user: 'What is\n2 + 2?',
		assistant: 'It is',
	});
	expect(chunk(' four.')).toBeUndefined();
});

test('tool rounds keep the first transcript and stream only the answer', async () => {
	const transform = voice_transcript();
	const message = await voice_message();
	const done = { ...message, assistant: '', final: true };
	expect(transform({ ...done, stream: {} })).toBeUndefined();
	const stream = {};
	transform({
		stream,
		...message,
		assistant: '<transcript>Run the tests.</transcript>',
		final: false,
	});
	const first = transform({ ...done, stream });
	expect(first).toEqual({ user: 'Run the tests.', assistant: '' });

	const next = { ...message, ...first, stream: {}, final: false };
	expect(
		transform({
			...next,
			assistant: '<transcript>Run tests.</transcript>',
		}),
	).toEqual({ assistant: '' });
	expect(
		transform({ ...next, assistant: '\n\nAll passed.' }),
	).toEqual({
		user: 'Run the tests.',
		assistant: 'All passed.',
	});
});

test('unmarked answers stream unchanged and incomplete tags are not lost or shared', async () => {
	const transform = voice_transcript();
	const message = await voice_message();
	const stream = {};
	const partial = '<transcript>Unfinished';
	transform({ stream, ...message, assistant: partial, final: false });
	const other = { ...message, stream: {}, final: false };
	expect(transform({ ...other, assistant: 'Hello' })).toBeUndefined();
	const assistant = '<transcript>Example</transcript>';
	expect(transform({ ...other, assistant })).toBeUndefined();
	expect(
		transform({ stream, ...message, assistant: '', final: true }),
	).toEqual({ assistant: partial });
	expect(
		transform({
			stream: {},
			user: '[Voice note]',
			assistant,
			final: false,
		}),
	).toBeUndefined();
});

test('a gap in plain Space presses never sends a voice note before release', async () => {
	const { talk, ctx, key, send, stop } = fixture();
	await talk.setup({ provider: 'native-audio' });
	vi.useFakeTimers();
	onTestFinished(() => {
		vi.useRealTimers();
	});
	key('press');
	vi.advanceTimersByTime(500);
	key('press');
	vi.advanceTimersByTime(30);
	key('press');
	vi.advanceTimersByTime(181);
	key('press');
	vi.advanceTimersByTime(5000);
	expect(stop).not.toHaveBeenCalled();
	expect(send).not.toHaveBeenCalled();
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('Enter send'),
	);
	key('release');
	expect(send).toHaveBeenCalledTimes(1);
});

test('/talk counts down captured audio and keeps recording at the limit', async () => {
	const { talk, ctx, input, key, feed, send } = fixture();
	await talk.setup({ provider: 'native-audio' });
	input.toggle(ctx);
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('20:00 left'),
	);
	const second = new Uint8Array(32_000);
	feed(second);
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('19:59 left'),
	);

	for (let n = 1; n < 1200; n++) feed(second);
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('At limit'),
	);
	feed(second);
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('Over limit'),
	);
	expect(send).not.toHaveBeenCalled();
	key('press', 'escape');
	expect(ctx.set_status).toHaveBeenLastCalledWith('');
});

test('a three-minute voice note reaches the host intact on OpenAI', async () => {
	const { ctx, send } = fixture();
	const target = { ...ctx.attachments, provider: 'openai' };
	expect(native_audio.supports(target)).toBe(true);
	const recording = native_audio.open(target);
	const pcm = new Uint8Array(3 * 60 * 32_000);
	recording.send(pcm);
	await recording.finish();
	const url = v.parse(v.string(), send.mock.calls[0][1].audio_url);
	expect(Buffer.byteLength(url.split(',')[1], 'base64')).toBe(
		44 + pcm.length,
	);
});

test('a partial PCM sample cannot be sent as a voice note', async () => {
	const { ctx, send } = fixture();
	const recording = native_audio.open(ctx.attachments);
	recording.send(Uint8Array.of(1));
	await expect(recording.finish()).rejects.toThrow(/16-bit/);
	expect(send).not.toHaveBeenCalled();
});

test('Escape and session cancellation discard native recordings', async () => {
	const { talk, input, ctx, key, send, stop, controller } = fixture();
	await talk.setup({ provider: 'native-audio' });
	input.toggle(ctx);
	key('press', 'escape');
	input.toggle(ctx);
	controller.abort();
	key('release');
	expect(stop).toHaveBeenCalledTimes(2);
	expect(send).not.toHaveBeenCalled();
});

test('unavailable native audio never starts the recorder or falls back to transcription', async () => {
	const { talk, input, ctx, notify, stop } = fixture();
	const unavailable = { ...ctx, attachments: undefined };
	const status = await talk.setup({ provider: 'native-audio' });
	expect(
		talk_report(status, unavailable).sections[0].rows?.[0].value,
	).toBe('unavailable');
	input.toggle(unavailable);
	input.cancel();
	expect(stop).not.toHaveBeenCalled();
	expect(notify).toHaveBeenCalledWith(
		expect.stringContaining('idle main chat'),
	);
});

test.each([
	{ provider: 'openai', model: 'other' },
	{ provider: 'other', model: 'gpt-6.3-astra' },
])(
	'Talk checks the attachment destination before recording: %o',
	async (target) => {
		const { talk, input, ctx, notify, stop } = fixture();
		await talk.setup({ provider: 'native-audio' });
		input.toggle({
			...ctx,
			attachments: { ...ctx.attachments, ...target },
		});
		input.cancel();
		expect(stop).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(
			expect.stringContaining('Astra'),
		);
	},
);

test('a rejected voice note reports the host error and leaves the composer free', async () => {
	const { talk, input, ctx, send, notify, key } = fixture();
	await talk.setup({ provider: 'native-audio' });
	send.mockRejectedValueOnce(new Error('The conversation changed.'));
	input.toggle(ctx);
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		expect.stringContaining('Enter'),
	);
	key('press', 'return');
	expect(ctx.set_status).toHaveBeenLastCalledWith('');
	await vi.waitFor(() =>
		expect(notify).toHaveBeenCalledWith(
			'Talk: The conversation changed.',
		),
	);
});

test('Escape while transcribing cancels the upload and leaves Talk ready to record', async () => {
	const { talk, input, ctx, key, notify } = fixture();
	await talk.setup({ provider: 'openai-compatible', key: 'k1' });

	const upload = vi.spyOn(globalThis, 'fetch').mockImplementation(
		(_url, init) =>
			new Promise((_, reject) => {
				init?.signal?.addEventListener('abort', () =>
					reject(init.signal?.reason),
				);
			}),
	);

	onTestFinished(() => {
		upload.mockRestore();
	});
	input.toggle(ctx);
	key('press', 'return');
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		'Transcribing… │ Esc cancels',
	);
	expect(key('press', 'escape')).toBe(true);
	expect(upload.mock.calls[0][1]?.signal?.aborted).toBe(true);
	expect(ctx.set_status).toHaveBeenLastCalledWith('');
	input.toggle(ctx);
	// The cancelled upload settles after the next recording starts.
	await new Promise((resolve) => setTimeout(resolve));
	expect(ctx.set_status).toHaveBeenLastCalledWith(
		'Listening │ Esc cancels',
	);
	expect(ctx.composer.text()).toBe('unfinished');
	expect(notify).not.toHaveBeenCalled();
	expect(key('press', 'escape')).toBe(true);
	expect(key('press', 'escape')).toBe(false);
});
