import { builtin_models, type Model } from '@svarness/ai';
import { Conversation } from '@svarness/core';
import { mkdtempDisposableSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { attachment_options } from './attachment.ts';
import { create_live_model, open_model_access } from './index.ts';

const openai = { provider: 'openai', model: 'gpt-6.2-sol' };

const data = 'data:application/pdf;base64,JVBERi0xLjQK';

const part = {
	type: 'input_file',
	filename: 'notes.pdf',
	file_data: data,
};

const responses_model = (): Model =>
	builtin_models()
		.get_models('openai')
		.find((m) => m.api === 'openai-responses')!;

test('attachment_options requires a Responses API and matching destination upfront and on payload', () => {
	const model = { ...responses_model(), id: openai.model };
	const attachment = { ...openai, part };

	expect(() =>
		attachment_options(
			{ ...model, api: 'unsupported-responses' },
			attachment,
			() => openai,
		),
	).toThrow(/cannot send attachment/);

	expect(() =>
		attachment_options(
			{ ...model, id: 'other-model' },
			attachment,
			() => openai,
		),
	).toThrow(/destination changed/);

	expect(() =>
		attachment_options(model, attachment, () => ({
			...openai,
			provider: 'openai-codex',
		})),
	).toThrow(/destination changed/);

	const current = { ...openai };
	const options = attachment_options(
		model,
		attachment,
		() => current,
	);

	expect(options.cacheRetention).toBe('none');
	expect(options.onPayload?.({ input: [] }, model)).toBeUndefined();

	current.model = 'gpt-6.1-sol';
	expect(() => options.onPayload?.({ input: [] }, model)).toThrow(
		/destination changed/,
	);
});

function response(tool: number) {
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
			response: { status: 'completed', usage: { input_tokens: 0 } },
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

async function offline(fail = false) {
	const dir = mkdtempDisposableSync(
		join(tmpdir(), 'svarness-attachment-'),
	);

	onTestFinished(() => dir.remove());
	const auth_path = join(dir.path, 'auth.json');

	writeFileSync(
		auth_path,
		JSON.stringify({
			openai: { type: 'api_key', key: 'offline' },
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

				if (fail) return new Response(json, { status: 400 });

				return response(bodies.length === 1 ? 1 : 0);
			},
		});
	};

	const target = { ...openai };
	const list = vi.fn(async () => 'files');

	const model = create_live_model(
		{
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
			suggesting: () => false,
			caching: () => ({ session: 'shared', retention: 'long' }),
		},
	);

	const chat = new Conversation({ model });
	onTestFinished(() => chat.dispose());

	return {
		chat,
		target,
		bodies,
		contexts,
		list,
		send: (model_text?: string) =>
			chat.send_batch([{ text: 'Read the file' }], {
				...target,
				part,
				model_text,
			}),
	};
}

test('attachment rides each tool round on the original message without caching or persisting', async () => {
	const { chat, send, bodies, contexts } = await offline();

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

	await chat.send('Next');
	expect(chat.error).toBeUndefined();
	expect(bodies).toHaveLength(3);
	expect(bodies[2]).toContain('shared');
	expect(bodies[2]).toContain('Read the file');
	expect(bodies[2]).not.toContain(model_text);
	expect(bodies[2]).not.toContain(data);
	expect(contexts.join()).not.toContain(data);
});

test('a model change during a tool call blocks the next attachment request', async () => {
	const { chat, send, target, bodies, list } = await offline();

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
	const { chat, send, bodies } = await offline(true);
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
