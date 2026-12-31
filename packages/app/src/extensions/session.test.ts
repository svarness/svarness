import { Conversation } from '@svarness/core';
import { run_call, type CredentialSource } from '@svarness/model';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { Settings } from '../settings/settings.svelte.ts';
import { open_test_session } from '../test/session.ts';
import { extension_session } from './session.ts';

test('a command reads detached, masked transcript text and the effective selection without extra tools', () => {
	const chat = new Conversation({
		model: { async reply() {} },
		redact: (text) => text.replace('secret', '[masked]'),
	});

	onTestFinished(() => chat.dispose());
	chat.restore([
		{
			role: 'user',
			text: 'secret',
			images: [
				{ name: 'private', mime: 'image/png', data: 'aaa', bytes: 3 },
			],
		},
		{
			role: 'assistant',
			text: 'done',
			thinking: { text: 'private', started_at: 0 },
		},
	]);
	const override = { provider: 'local', model: 'fake' };

	const settings = new Settings(
		undefined,
		undefined,
		undefined,
		override,
	);

	settings.session_model.select({
		provider: 'saved',
		model: 'other',
		thinking: 'low',
	});

	const access = {
		configured: async () => [],
		models: () => [],
		classify: async () => undefined,
	};

	const session = extension_session(
		{ chat, access, run_call, settings, session: () => 'initial' },
		new AbortController().signal,
	);

	expect(session.id()).toBe('initial');
	expect(session.model()).toEqual({ ...override, thinking: 'low' });
	const messages = session.history();
	expect(messages).toEqual([
		{ role: 'user', text: '[masked]' },
		{ role: 'assistant', text: 'done' },
	]);
	expect(() =>
		Object.assign(messages[0], { text: 'replace' }),
	).toThrow();
	expect(chat.messages[0].text).toBe('secret');
});

test('structured history preserves view positions, masks snapshots and leaves the plain transcript alone', () => {
	const chat = new Conversation({
		model: { async reply() {} },
		redact: (text) => text.replaceAll('secret', 'masked'),
	});

	onTestFinished(() => chat.dispose());

	const record = {
		name: 'secret',
		data: { label: 'secret' },
		script: 'private script',
	};

	const quoted = ['```text', '::view(index=0)', '```'].join('\n');
	chat.restore([
		{
			role: 'assistant',
			text: [
				quoted,
				'_View "secret" (data recorded)_',
				'secret text',
				'_View "Missing" (data recorded)_',
			].join('\n\n'),
			marker_text: [
				quoted,
				'::view(index=0)',
				'secret text',
				'::view(index=1)',
			].join('\n\n'),
			views: [
				record,
				{
					name: 'Missing',
					data: null,
					error: 'secret error',
				},
			],
			thinking: { text: 'hidden', started_at: 0 },
		},
	]);

	const session = extension_session(
		{
			chat,
			settings: new Settings(),
			session: () => 'active',
			run_call,
			access: {
				configured: async () => [],
				models: () => [],
				classify: async () => undefined,
			},
		},
		new AbortController().signal,
	);

	const [plain] = session.history();
	expect(plain).not.toHaveProperty('parts');
	const [rich] = session.history({ structured: true });
	expect(rich.text).toBe(plain.text);
	expect(rich.parts).toEqual([
		{ type: 'markdown', content: quoted },
		{
			type: 'view',
			name: 'masked',
			data: { label: 'masked' },
		},
		{ type: 'markdown', content: 'masked text' },
		{
			type: 'view',
			name: 'Missing',
			data: null,
			error: 'masked error',
		},
	]);
	const part = rich.parts![1];

	if (part.type !== 'view') throw new Error('Missing view');
	Object.assign(part.data!, { label: 'changed' });
	expect(chat.messages[0].views![0].data).toEqual({
		label: 'secret',
	});
	chat.restore([
		{
			role: 'assistant',
			text: 'Edit',
			changes: [
				{
					path: 'example',
					before: 'secret',
					after: 'new secret',
					status: 'applied',
				},
			],
		},
	]);
	expect(session.history()[0]).not.toHaveProperty('changes');
	expect(session.history({ structured: true })[0]).not.toHaveProperty(
		'changes',
	);
	expect(session.history({ changes: true })[0].changes).toEqual([
		{
			path: 'example',
			before: 'masked',
			after: 'new masked',
			status: 'applied',
		},
	]);
});

test('switching away and back cannot revive an earlier command; disposal ends the latest one', async () => {
	const {
		chat,
		session: { services },
		close,
	} = open_test_session();

	const settings = new Settings();
	const providers = Promise.withResolvers<CredentialSource[]>();
	const configured = vi.fn(() => providers.promise);
	const models = vi.fn(() => []);

	const open = () =>
		extension_session(
			{
				chat,
				access: {
					configured,
					models,
					classify: async () => undefined,
				},
				settings,
				run_call,
				session: () => services.current_session(),
			},
			services.session_signal!(),
		);

	const first = open();
	const id = first.id()!;
	await chat.send('hello');
	const lifetime = services.session_signal!();
	const pending = first.models();
	expect(configured).toHaveBeenCalledOnce();
	services.new_session();
	expect(() => first.history()).toThrow();
	services.resume_session(id);
	expect(() => first.model()).toThrow();
	providers.resolve([
		{ provider: 'local', source: 'stored', type: 'oauth' },
	]);
	await expect(pending).rejects.toBe(lifetime.reason);
	await expect(first.models()).rejects.toBe(lifetime.reason);
	expect(configured).toHaveBeenCalledOnce();
	expect(models).not.toHaveBeenCalled();
	const resumed = open();
	expect(resumed.id()).toBe(id);
	await expect(resumed.models()).resolves.toEqual([]);

	const active = services.session_signal!();
	configured.mockRejectedValueOnce(new Error('Private error'));
	const closing = resumed.models();
	close();
	await expect(closing).rejects.toBe(active.reason);
	expect(() => resumed.history()).toThrow();
});
