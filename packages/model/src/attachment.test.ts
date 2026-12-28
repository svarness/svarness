import { PhotonImage } from '@silvia-odwyer/photon-node';
import { Conversation } from '@svarness/core';
import type { ExtensionAttachment } from '@svarness/domain/harness-api';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { attachment_options } from './attachment.ts';
import { create_live_model, open_model_access } from './index.ts';

const openai = { provider: 'openai', model: 'gpt-6.2-sol' };
const codex = { ...openai, provider: 'openai-codex' };

const data = 'data:application/pdf;base64,JVBERi0xLjQK';

const part = {
	type: 'input_file',
	filename: 'notes.pdf',
	file_data: data,
};

function response(tool: number, input_tokens = 0) {
	const item = tool
		? {
				type: 'function_call',
				name: 'list',
				call_id: `call_${tool}`,
				id: `fc_${tool}`,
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
		{
			type: 'response.completed',
			response: { status: 'completed', usage: { input_tokens } },
		},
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
		join(tmpdir(), 'svarness-attachment-'),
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
	const compaction = { enabled: false, keep_recent_tokens: 1 };
	const second = vi.fn((_window: number) => response(0));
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

				if (fail) return new Response(json, { status: 400 });

				if (bodies.length === 2) return second(model.contextWindow);

				return response(bodies.length === 1 ? 1 : 0);
			},
		});
	};

	const images = { block: false, resize: false };
	const requests = { fast_for: () => false };
	const target = { ...openai, provider };
	const list = vi.fn(async () => 'files');

	const model = create_live_model(
		{
			images: () => images,
			list,
			read: async () => '',
			codemode: async () => '',
		},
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
		compaction: () => compaction,
	});

	onTestFinished(() => chat.dispose());

	return {
		chat,
		compaction,
		second,
		images,
		send: (model_text?: string) =>
			chat.send_batch([{ text: 'Read the file' }], {
				...target,
				part,
				model_text,
			}),
		target,
		bodies,
		contexts,
		model,
		list,
		access,
		requests,
	};
}

test('Block images covers both inline and referenced extension images on every request', async () => {
	const { chat, images, bodies } = await offline(openai.provider);
	images.block = true;

	const parts: ExtensionAttachment[] = [
		{ type: 'input_image', image_url: 'data:image/png;base64,AAAA' },
		{ type: 'input_image', file_id: 'file-1' },
	];

	for (const image of parts) {
		await chat.send_batch([{ text: 'Look' }], {
			...openai,
			part: image,
		});
		expect(chat.error).toBeUndefined();
	}

	expect(bodies).toHaveLength(3);

	for (const body of bodies) {
		expect(body).toContain('images are blocked');
		expect(body).not.toContain('input_image');
	}
});

test('Resize images also processes inline extension images without storing them', async () => {
	const { chat, images, bodies } = await offline(openai.provider);
	images.resize = true;

	const png = new PhotonImage(
		new Uint8Array(3000 * 30 * 4),
		3000,
		30,
	);

	const url =
		'data:image/png;base64,' +
		Buffer.from(png.get_bytes()).toString('base64');

	png.free();
	await chat.send_batch([{ text: 'Look' }], {
		...openai,
		part: { type: 'input_image', image_url: url, detail: 'high' },
	});
	expect(chat.error).toBeUndefined();

	const image = JSON.parse(bodies[0]).input.find(
		(item: { role: string }) => item.role === 'user',
	).content[1];

	expect(image.detail).toBe('high');

	const resized = PhotonImage.new_from_byteslice(
		Buffer.from(image.image_url.split(',')[1], 'base64'),
	);

	expect(resized.get_width()).toBe(2000);
	resized.free();
	expect(JSON.stringify(chat.messages)).not.toContain('data:image');
});

test('the chosen adapter must implement Responses attachments', async () => {
	const { access } = await offline(openai.provider);
	const { model } = await access.resolve(openai);
	expect(() =>
		attachment_options(
			{ ...model, api: 'unsupported-responses' },
			{ ...openai, part },
			() => openai,
		),
	).toThrow(/cannot send attachment/);
});

test.each([openai.provider, codex.provider])(
	'%s gets one attachment per tool round, attached to the original message only',
	async (provider) => {
		const { chat, send, target, bodies, contexts, model } =
			await offline(provider);

		chat.restore([
			{ role: 'user', text: 'Earlier' },
			{ role: 'assistant', text: 'OK' },
		]);
		const model_text = 'Extract the invoice total and currency.';
		const sent = send(model_text);
		chat.enqueue('Also', [], 'steer');
		await sent;
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(2);

		for (const body of bodies) {
			expect(body).not.toContain('prompt_cache_key');
			expect(body.match(/input_file/g)).toHaveLength(1);
			expect(JSON.parse(body).input).toContainEqual({
				role: 'user',
				content: [{ type: 'input_text', text: model_text }, part],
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
		expect(bodies[2]).toContain('Read the file');
		expect(bodies.slice(2).join()).not.toContain(model_text);
		expect(bodies.slice(2).join()).not.toContain(data);
		expect(contexts.join()).not.toContain(data);
	},
);

test.each([codex.provider, openai.provider])(
	'Fast requests priority and preserves %s attachments across speed changes',
	async (provider) => {
		const { chat, send, bodies, requests, list } =
			await offline(provider);

		requests.fast_for = () => true;
		list.mockImplementation(async () => {
			requests.fast_for = () => false;

			return 'files';
		});
		await send();
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(2);
		expect(bodies[0]).toContain(data);
		expect(JSON.parse(bodies[0]).service_tier).toBe('priority');
		expect(JSON.parse(bodies[1])).not.toHaveProperty('service_tier');
	},
);

test.each(['threshold', 'overflow'])(
	'%s compaction after steering keeps the attachment on its original message',
	async (trigger) => {
		const { chat, send, model, bodies, compaction, second } =
			await offline(openai.provider);

		compaction.enabled = true;
		second.mockImplementationOnce((window) =>
			trigger === 'threshold'
				? response(2, window - 1000)
				: Response.json(
						{ error: { code: 'context_length_exceeded' } },
						{ status: 400 },
					),
		);
		chat.restore([
			{ role: 'user', text: 'Earlier' },
			{ role: 'assistant', text: 'Done' },
			{ role: 'user', text: 'Earlier again' },
			{ role: 'assistant', text: 'Done' },
		]);
		model.summarize = async ({ messages }) => {
			expect(JSON.stringify(messages)).not.toContain(data);

			return { summary: 'Earlier tasks', tokens: 3 };
		};

		const sent = send();
		chat.enqueue('Also', [], 'steer');
		await sent;
		expect(chat.error).toBeUndefined();
		expect(bodies).toHaveLength(3);
		const final = bodies[2];
		expect(final).toContain('Earlier tasks');
		expect(final).toContain('Also');
		expect(final.match(/input_file/g)).toHaveLength(1);
		expect(JSON.parse(final).input).toContainEqual({
			role: 'user',
			content: [{ type: 'input_text', text: 'Read the file' }, part],
		});
		expect(JSON.stringify(chat.messages)).not.toContain(data);
	},
);

test('switching providers cannot redirect an attachment', async () => {
	const { chat, send, target, bodies } = await offline(
		openai.provider,
	);

	const sent = send();
	target.provider = codex.provider;
	await sent;
	expect(chat.error).toMatch(/destination changed/);
	expect(chat.messages).toEqual([]);
	expect(bodies).toEqual([]);
});

test('a model change during a tool call blocks the next attachment request', async () => {
	const { chat, send, target, bodies, list } = await offline(
		codex.provider,
	);

	list.mockImplementation(async () => {
		target.model = 'gpt-6.1-sol';

		return 'files';
	});
	await send();
	expect(chat.error).toMatch(/destination changed/);
	expect(bodies).toHaveLength(1);
	expect(JSON.stringify(chat.messages)).not.toContain(data);
});

test('an echoed failed request stays out of diagnostics and history', async () => {
	const { chat, send, bodies } = await offline(openai.provider, true);
	vi.stubEnv('SVARNESS_DEBUG_PAYLOAD', '1');

	const debug = vi
		.spyOn(console, 'error')
		.mockImplementation(() => {});

	onTestFinished(() => {
		debug.mockRestore();
		vi.unstubAllEnvs();
	});
	await send();
	expect(bodies[0]).toContain(data);
	expect(chat.messages).toEqual([]);
	expect(chat.error).toMatch(/Model request failed/);
	expect(chat.error).not.toContain(data);
	expect(JSON.stringify(debug.mock.calls)).not.toContain(data);
});
