import { Conversation } from '@svarness/core';
import type { CommandRunner, ToolHooks } from '@svarness/domain';
import { run_call } from '@svarness/model';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { Settings } from '../settings/settings.svelte.ts';
import { extension_session } from './session.ts';

function session_tasks(hooks: ToolHooks = {}) {
	const run = vi.fn<CommandRunner['run']>(async (command) => ({
		output: command,
		exit_code: 0,
		timed_out: false,
		omitted: 0,
	}));

	const chat = new Conversation({
		model: { async reply() {} },
		shell: { cwd: '/project', run },
		redact: (text) => text.replaceAll('secret', '[masked]'),
	});

	onTestFinished(() => chat.dispose());
	const lifetime = new AbortController();

	const { tasks } = extension_session(
		{
			session: () => 'active',
			chat,
			run_call,
			hooks: () => hooks,
			settings: new Settings(),
			access: {
				configured: async () => [],
				models: () => [],
				classify: async () => undefined,
			},
		},
		lifetime.signal,
	);

	return { chat, tasks, run, lifetime };
}

test('extensions see masked shared tasks but cannot read or cancel a local !! task', async () => {
	const { chat, tasks, run } = session_tasks();
	run.mockImplementationOnce(
		(_, { signal }) =>
			new Promise((_, reject) => {
				signal.addEventListener(
					'abort',
					() => reject(signal.reason),
					{ once: true },
				);
			}),
	);
	const local = chat.run_bang('!! private');
	const hidden = chat.tasks.background(chat.tasks.foreground[0].id);
	await local;
	const done = Promise.withResolvers<void>();
	chat.tasks.on_complete(() => done.resolve());
	const shared = chat.tasks.start({ command: 'secret' });
	await done.promise;
	const listed = await tasks.list();
	expect(listed).toHaveLength(1);
	expect(listed[0]).toMatchObject({
		id: shared.id,
		command: '[masked]',
		output: '[masked]',
	});
	await expect(tasks.status(hidden.id)).rejects.toThrow(
		'Unknown task',
	);
	await expect(tasks.cancel(hidden.id)).rejects.toThrow(
		'Unknown task',
	);
	expect(run.mock.calls[0][1].signal.aborted).toBe(false);
});

test('extension starts respect shell policy, and listing cannot bypass result hooks', async () => {
	const { tasks, run, chat } = session_tasks({
		async before({ name }) {
			if (name === 'run_command') return 'Blocked: secret';
		},
		async after({ name }) {
			if (name === 'run_command') return 'Withheld: secret';
		},
	});

	await expect(tasks.start({ command: 'test' })).rejects.toThrow(
		'Blocked: [masked]',
	);
	expect(run).not.toHaveBeenCalled();
	const shared = chat.tasks.start({ command: 'private' });
	await expect(tasks.status(shared.id)).rejects.toThrow(
		'Withheld: [masked]',
	);
	await expect(tasks.list()).rejects.toThrow('Withheld: [masked]');
});

test('ending the session during a shell hook stops the launch and invalidates the task handle', async () => {
	const { run, tasks, lifetime } = session_tasks({
		async before({ name }) {
			if (name === 'run_command') lifetime.abort();

			return undefined;
		},
	});

	await expect(tasks.start({ command: 'test' })).rejects.toThrow();
	expect(run).not.toHaveBeenCalled();
	await expect(tasks.list()).rejects.toBe(lifetime.signal.reason);
});
