import { Settings } from '@svarness/app/settings/settings.svelte';
import { open_test_session } from '@svarness/app/test/session';
import type { ChatModel, RequestMessage } from '@svarness/domain';
import type {
	ExtensionContext,
	ExtensionSessionEnd,
	ExtensionSessionStart,
} from '@svarness/domain/harness-api';
import * as live from '@svarness/model';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import {
	bind_live_services,
	open_live_model,
} from '../../live-model.ts';
import { test_models } from '../../test/settings.ts';
import { extension_ports } from '../index.ts';

async function command_fixture() {
	const access = await test_models();
	const cwd = dirname(access.auth_path);
	const settings = new Settings();

	const unavailable = async (): Promise<never> => {
		throw new Error('Unexpected tool call');
	};

	const opened = open_live_model(
		live,
		cwd,
		{ read: unavailable, list: unavailable, codemode: unavailable },
		settings,
		access,
	);

	const sent: RequestMessage[] = [];

	const model: ChatModel = {
		async reply({ messages, on_event }) {
			const last = messages.at(-1);

			if (last?.attachment) sent.push(last);
			on_event({ type: 'text', delta: 'Received' });
		},
	};

	const { chat, session, stores, close } = open_test_session(
		model,
		() => false,
	);

	const slot = opened.extensions.user;
	onTestFinished(() => {
		slot.found.dispose();
		close();
	});
	opened.bind(
		chat,
		{ model, ...extension_ports(opened.extensions) },
		{
			stores,
			workspace: cwd,
			session: () => session.services.current_session(),
		},
	);
	bind_live_services(session, opened);
	let focused = true;
	slot.host = { main: () => focused };
	let received: ExtensionContext;
	await slot.found.register(
		(api) => {
			api.register_command({
				name: 'listen',
				description: 'Test attachment',
				run(_, ctx) {
					received = ctx;
				},
			});
			api.on('tool_call', (_, ctx) => {
				received = ctx;
			});
		},
		join(cwd, 'listener.ts'),
	);

	const command = async () => {
		await slot.run('listen', '');

		return received;
	};

	return {
		access,
		slot,
		settings,
		chat,
		services: session.services,
		command,
		sent,
		blur: () => {
			focused = false;
		},
		latest: () => received,
	};
}

const destination = {
	provider: 'openai-codex',
	model: 'gpt-6.2-sol',
};

const sample = { type: 'input_file', file_id: 'file-123' };

test('a live slash command gets the active session and attachments, but model hooks get neither', async () => {
	const { slot, settings, command, sent, latest } =
		await command_fixture();

	expect((await command()).attachments).toBeUndefined();
	settings.session_model.select(destination);
	const ctx = await command();

	expect(ctx.session?.model()).toMatchObject(destination);
	expect(ctx.attachments).toMatchObject(destination);
	await ctx.attachments!.send('Read this', sample);
	expect(sent).toMatchObject([
		{
			text: 'Read this',
			attachment: { ...destination, part: sample },
		},
	]);
	expect(ctx.session?.history()).toMatchObject([
		{ role: 'user', text: 'Read this' },
		{ role: 'assistant', text: 'Received' },
	]);
	await expect(
		ctx.attachments!.send('Read this', sample),
	).rejects.toThrow(/conversation changed/);
	await slot.hooks.before!(
		{ name: 'read', input: {} },
		new AbortController().signal,
	);
	expect(latest().attachments).toBeUndefined();
	expect(latest().session).toBeUndefined();
	expect(latest().composer).toBeUndefined();
});

test('attachment instructions stay out of the visible message and history', async () => {
	const { settings, command, sent, chat } = await command_fixture();
	settings.session_model.select(destination);
	const ctx = await command();
	const model_text = 'Extract the invoice total and currency.';

	const pending = ctx.attachments!.send('Invoice.pdf', sample, {
		model_text,
	});

	expect(chat.messages[0].text).toBe('Invoice.pdf');
	await pending;
	expect(sent[0].text).toBe(model_text);
	expect(ctx.session!.history()[0].text).toBe('Invoice.pdf');
	expect(JSON.stringify(chat.messages)).not.toContain(model_text);
});

test('model discovery reads current providers without leaking credentials or requesting a reply', async () => {
	const { access, command } = await command_fixture();
	const session = (await command()).session!;

	const stream = vi.fn((): never => {
		throw new Error('Unexpected model request');
	});

	access.stream = stream;
	await expect(session.models()).resolves.toEqual([]);
	writeFileSync(
		access.auth_path,
		JSON.stringify({
			openai: {
				type: 'oauth',
				access: 'private-token',
				refresh: 'private-refresh',
				expires: 1,
				accountId: 'private-account',
			},
		}),
	);
	const models = await session.models();
	expect(models.length).toBeGreaterThan(0);
	expect(models).toStrictEqual(access.models('openai'));

	writeFileSync(access.auth_path, '{');
	await expect(session.models()).rejects.toThrow(
		/^Cannot list configured models\.$/,
	);
	expect(stream).not.toHaveBeenCalled();
});

test('commands see only configured model details in catalogue order', async () => {
	const { access, command } = await command_fixture();
	access.configured = async () => [
		{ provider: 'z', source: 'stored', type: 'oauth' },
		{ provider: 'a', source: 'API_KEY', type: 'api_key' },
	];

	const reasoning: live.ModelInfo = {
		provider: 'z',
		id: 'chat-2',
		name: 'Quick',
		context_window: 8192,
		thinking: ['low', 'high'],
	};

	const plain = {
		provider: 'a',
		id: 'chat-3',
		name: 'Quick',
		thinking: [],
	};

	const other = { ...plain, provider: 'z', name: 'Slow' };

	const internal = {
		...reasoning,
		thinking: [...reasoning.thinking],
		token: 'private',
	};

	access.models = (provider) =>
		provider === 'z' ? [internal, other] : [plain];

	const session = (await command()).session!;
	const models = await session.models();
	expect(models).toStrictEqual([reasoning, other, plain]);
	expect(Object.isFrozen(models)).toBe(true);
	expect(Object.isFrozen(models[0])).toBe(true);
	expect(Object.isFrozen(models[0].thinking)).toBe(true);

	internal.name = 'Renamed';
	internal.thinking.pop();
	expect(models[0]).toStrictEqual(reasoning);
	expect((await session.models())[0]).toMatchObject({
		name: 'Renamed',
		thinking: ['low'],
	});
});

test('session events follow live identities without Agents and stop on unload', async () => {
	const { slot, services, chat } = await command_fixture();
	const { found } = slot;
	const events: (ExtensionSessionStart | ExtensionSessionEnd)[] = [];
	const order: string[] = [];
	await found.register((api) => {
		api.on('session_start', (event) => {
			events.push(event);
			order.push(event.reason);
		});
		api.on('session_end', (event) => {
			events.push(event);
			order.push(event.signal.aborted ? event.reason : 'not aborted');
		});
		api.on('dispose', () => order.push('cleanup'));
	});

	const ready = () =>
		found.ready((source) => slot.context(found.signal, source));

	const first = services.current_session();
	expect(events).toEqual([]);
	ready();
	ready();
	expect(events[0]).toEqual({
		id: first,
		workspace: services.workspace,
		reason: 'new',
		signal: expect.any(AbortSignal),
	});
	expect(events[0].signal.aborted).toBe(false);
	await chat.send('Save this session');
	services.new_session();
	const second = services.current_session();
	expect(events[0].signal.aborted).toBe(true);
	expect(events[1].signal).toBe(events[0].signal);
	expect(events[2].signal.aborted).toBe(false);
	expect(() => services.resume_session('missing')).toThrow();
	services.resume_session(first);
	expect(events[4].signal).not.toBe(events[0].signal);
	services.branch_session(null);
	const branch = services.current_session();
	found.dispose();
	services.new_session();
	expect(order).toEqual([
		'new',
		'switch',
		'new',
		'switch',
		'resume',
		'switch',
		'branch',
		'dispose',
		'cleanup',
	]);
	expect(events.map(({ id }) => id)).toEqual([
		first,
		first,
		second,
		second,
		first,
		first,
		branch,
		branch,
	]);
});

test('changing the selected model invalidates an attachment before submission', async () => {
	const { settings, command, sent } = await command_fixture();
	settings.session_model.select(destination);
	const ctx = await command();
	settings.session_model.select({
		...destination,
		model: 'gpt-6.1-sol',
	});
	await expect(
		ctx.attachments!.send('Read this', sample),
	).rejects.toThrow(/conversation changed/);
	expect(sent).toEqual([]);
});

test('changing chat or leaving the composer invalidates a pending attachment', async () => {
	const { settings, slot, services, command, blur, sent } =
		await command_fixture();

	settings.session_model.select(destination);
	const first = await command();
	first.set_status('Attaching');
	services.new_session();
	expect(first.signal.aborted).toBe(true);
	expect(slot.status.size).toBe(0);
	await expect(
		first.attachments!.send('Read this', sample),
	).rejects.toThrow();
	expect(() => first.session!.history()).toThrow();
	const next = await command();
	blur();
	await expect(
		next.attachments!.send('Read this', sample),
	).rejects.toThrow(/conversation changed/);
	expect((await command()).attachments).toBeUndefined();
	expect(sent).toEqual([]);
});
