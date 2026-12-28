import { Conversation } from '@svarness/core';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { audio_options, prepare_audio } from './audio.ts';
import {
	create_live_model,
	open_model_access,
	supports_audio,
} from './index.ts';

const openai = { provider: 'openai', model: 'gpt-6.3-astra' };
const codex = { ...openai, provider: 'openai-codex' };

const wav = Buffer.from(
	'524946462800000057415645666d74201000000001000100803e0000007d0000020010006461746104000000aabbccdd',
	'hex',
);

const data = wav.toString('base64');

function response(tool: boolean) {
	const item = tool
		? {
				type: 'function_call',
				name: 'list',
				call_id: 'call_1',
				id: 'fc_1',
				arguments: '{"path":"."}',
			}
		: {
				type: 'message',
				id: 'msg_1',
				content: [{ type: 'output_text', text: 'Done' }],
			};

	const events = [
		{ type: 'response.output_item.added', output_index: 0, item },
		{ type: 'response.output_item.done', output_index: 0, item },
		{ type: 'response.completed', response: { status: 'completed' } },
	];

	return new Response(
		events
			.map((event) => `data: ${JSON.stringify(event)}\n\n`)
			.join(''),
		{
			headers: { 'Content-Type': 'text/event-stream' },
		},
	);
}

async function offline(provider: string, fail = false) {
	const dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-audio-'),
	);

	onTestFinished(() => dir.remove());
	const auth_path = join(dir.path, 'auth.json');

	const claim = btoa(
		JSON.stringify({
			'https://api.openai.com/auth': {
				chatgpt_account_id: 'offline',
			},
		}),
	);

	writeFileSync(
		auth_path,
		JSON.stringify({
			openai: { type: 'api_key', key: 'offline' },
			'openai-codex': {
				type: 'oauth',
				access: `a.${claim}.b`,
				refresh: 'test',
				expires: Date.now() + 3600_000,
			},
		}),
		{ mode: 0o600 },
	);
	const access = await open_model_access({ auth_path });
	onTestFinished(() => access.close());
	const bodies: string[] = [];
	const contexts: string[] = [];
	const stream = access.stream.bind(access);
	access.stream = (model, context, options) => {
		contexts.push(JSON.stringify(context));

		return stream(model, context, {
			...options,
			maxRetries: 0,
			fetch: async (_, request) => {
				const body = request?.body;

				const json =
					body instanceof Uint8Array
						? zstdDecompressSync(body).toString()
						: await new Response(body).text();

				bodies.push(json);

				return fail
					? new Response(json, { status: 400 })
					: response(bodies.length === 1);
			},
		});
	};

	const requests = { fast_for: () => false };
	const target = { ...openai, provider };
	const list = vi.fn(async () => 'files');

	const model = create_live_model(
		{ list, read: async () => '', codemode: async () => '' },
		() => target,
		Promise.resolve(access),
		undefined,
		undefined,
		{
			env_override: false,
			requests: () => requests,
			suggesting: () => false,
			caching: () => ({ session: 'shared', retention: 'long' }),
		},
	);

	const chat = new Conversation({
		model,
		compaction: () => ({ enabled: false, keep_recent_tokens: 1 }),
	});

	onTestFinished(() => chat.dispose());

	return {
		chat,
		target,
		bodies,
		contexts,
		model,
		list,
		access,
		requests,
	};
}

test('a malformed user item cannot redirect audio to the next message', async () => {
	const { access } = await offline(openai.provider);
	const { model } = await access.resolve(openai);
	const base64 = vi.fn(() => data);

	const { onPayload: on_payload } = audio_options(
		model,
		{ provider: openai.provider, user: 0, base64 },
		() => openai,
	);

	const input = [{ role: 'user' }, { role: 'user', content: [] }];

	expect(() =>
		on_payload?.({ model: openai.model, input }, model),
	).toThrow(/Cannot attach audio/);
	expect(base64).not.toHaveBeenCalled();
});

test.each([openai.provider, codex.provider])(
	'%s gets one WAV per tool round, attached to the original message only',
	async (provider) => {
		const { chat, target, bodies, contexts, model } =
			await offline(provider);

		chat.restore([
			{ role: 'user', text: 'Earlier' },
			{ role: 'assistant', text: 'OK' },
		]);
		const bytes = Buffer.from(wav);
		const sent = chat.send_audio(bytes, target, 'Listen');
		bytes.fill(0);
		chat.enqueue('Also', [], 'steer');
		await sent;
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(2);

		for (const body of bodies) {
			expect(body).not.toContain('prompt_cache_key');
			expect(body.match(/input_audio/g)).toHaveLength(1);
			expect(JSON.parse(body).input).toContainEqual({
				role: 'user',
				content: [
					{ type: 'input_text', text: '[Voice note]\nListen' },
					{
						type: 'input_audio',
						audio_url: `data:audio/wav;base64,${data}`,
					},
				],
			});
		}

		expect(bodies[1]).toContain('Also');
		expect(bodies[1]).toContain('function_call_output');
		expect(JSON.stringify(chat.messages)).not.toContain(data);
		target.provider = openai.provider;
		await chat.send('Next');
		await model.name!({
			messages: chat.messages,
			signal: new AbortController().signal,
		});
		await chat.compact();
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(5);
		expect(bodies[2]).toContain('shared');
		expect(bodies.slice(2).join()).not.toContain(data);
		expect(contexts.join()).not.toContain(data);
	},
);

test.each([codex.provider, openai.provider])(
	'Fast requests priority and preserves %s audio across speed changes',
	async (provider) => {
		const { chat, target, bodies, requests, list } =
			await offline(provider);

		requests.fast_for = () => true;
		list.mockImplementation(async () => {
			requests.fast_for = () => false;

			return 'files';
		});
		await chat.send_audio(wav, target);
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain(data);
		expect(JSON.parse(bodies[0]).service_tier).toBe('priority');
		expect(JSON.parse(bodies[1])).not.toHaveProperty('service_tier');
	},
);

test('a three-minute voice note is not subject to the image size limit', () => {
	const note = Buffer.alloc(44 + 3 * 60 * 32_000);
	wav.copy(note);
	note.writeUInt32LE(note.length - 8, 4);
	note.writeUInt32LE(note.length - 44, 40);

	const audio = prepare_audio(note, codex, codex);
	expect(Buffer.byteLength(audio.base64(), 'base64')).toBe(
		note.length,
	);
});

test('unsupported destinations and malformed WAVs fail before submission', async () => {
	const { chat, bodies } = await offline(openai.provider);

	for (const target of [
		{ ...openai, model: 'other' },
		{ ...openai, provider: 'other' },
	]) {
		expect(supports_audio(target)).toBe(false);
		expect(() => chat.send_audio(wav, target)).toThrow(/Astra/);
	}

	expect(() => chat.send_audio(wav, codex)).toThrow(/Astra/);

	for (const bytes of [wav.subarray(0, 44), Buffer.alloc(48)])
		expect(() => chat.send_audio(bytes, openai)).toThrow(/WAV/);

	for (const offset of [4, 20, 22, 24, 34, 40]) {
		const bad = Buffer.from(wav);
		bad[offset]++;
		expect(() => chat.send_audio(bad, openai)).toThrow(/WAV/);
	}

	expect(chat.messages).toEqual([]);
	expect(bodies).toEqual([]);
});

test('switching between supported providers cannot redirect a recording', async () => {
	const { chat, target, bodies } = await offline(openai.provider);
	const sent = chat.send_audio(wav, target);
	target.provider = codex.provider;
	await sent;
	expect(chat.error).toMatch(/destination changed/);
	expect(chat.messages).toEqual([]);
	expect(bodies).toEqual([]);
});

test('a model change during a tool call blocks the next audio request', async () => {
	const { chat, target, bodies, list } = await offline(
		codex.provider,
	);

	list.mockImplementation(async () => {
		target.provider = openai.provider;

		return 'files';
	});
	await chat.send_audio(wav, target);
	expect(chat.error).toMatch(/destination changed/);
	expect(bodies).toHaveLength(1);
	expect(JSON.stringify(chat.messages)).not.toContain(data);
});

test('an echoed failed request stays out of diagnostics and history', async () => {
	const { chat, bodies } = await offline(openai.provider, true);
	vi.stubEnv('SVARNESS_DEBUG_PAYLOAD', '1');

	const debug = vi
		.spyOn(console, 'error')
		.mockImplementation(() => {});

	onTestFinished(() => {
		debug.mockRestore();
		vi.unstubAllEnvs();
	});
	await chat.send_audio(wav, openai);
	expect(bodies[0]).toContain(data);
	expect(chat.messages).toEqual([]);
	expect(chat.error).toMatch(/Model request failed/);
	expect(chat.error).not.toContain(data);
	expect(JSON.stringify(debug.mock.calls)).not.toContain(data);
});
