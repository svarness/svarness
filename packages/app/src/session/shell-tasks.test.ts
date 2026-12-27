import type { ChatModel, ShellTask } from '@svarness/domain';
import { create_command_runner } from '@svarness/local';
import { temp_folder, until } from '@svarness/test-support';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { open_test_session } from '../test/session.ts';

function setup(model: ChatModel) {
	const cwd = temp_folder('svarness-tasks-');

	const app = open_test_session(
		model,
		() => false,
		create_command_runner({ cwd }),
	);

	onTestFinished(app.close);

	return { ...app, cwd, services: app.session.services };
}

test('transfer runs once, releases the turn and cancels the original process group', async () => {
	const command =
		'echo started >> launches; sleep 30 & echo $!; wait';

	let transferred: ShellTask | undefined;

	const { chat, cwd, stores, services } = setup({
		async reply({ on_command }) {
			transferred = (await on_command!({ command })).task;
		},
	});

	const turn = chat.send('run');
	await until(() => !!chat.tasks.foreground[0]?.output);
	const { id, output } = chat.tasks.foreground[0];
	const pid = Number(output);
	expect(pid).toBeGreaterThan(1);
	chat.tasks.background(id, true);
	await turn;
	expect(transferred).toMatchObject({
		id,
		output,
		status: 'running',
	});
	expect(chat.phase).toBe('idle');
	chat.stop();
	expect(process.kill(pid, 0)).toBe(true);

	const result = await chat.run_task(
		{ action: 'cancel', id },
		new AbortController().signal,
	);

	expect(result.task?.status).toBe('stopped');
	await until(() => {
		try {
			process.kill(pid, 0);

			return false;
		} catch {
			return true;
		}
	});
	expect(readFileSync(join(cwd, 'launches'), 'utf8')).toBe(
		'started\n',
	);
	expect(chat.queue.items).toEqual([]);
	services.flush_session!();
	expect(stores.telemetry.counts().commands).toBe(1);
	expect(chat.messages[1].telemetry?.commands).toEqual([
		expect.objectContaining({ command, status: 'stopped' }),
	]);
});

test('a failed task steers the busy conversation once without sending its output', async () => {
	const completed = Promise.withResolvers<ShellTask>();

	const reply = vi.fn<ChatModel['reply']>(
		async ({ on_task, signal, steer, on_event }) => {
			const started = await on_task!(
				{
					action: 'start',
					command: 'echo private; exit 7',
					wake: true,
				},
				signal,
			);

			const task = await completed.promise;
			expect(task).toMatchObject({
				id: started.task?.id,
				output: 'private\n',
				exit_code: 7,
			});
			const mail = steer!();
			expect(mail).toHaveLength(1);
			expect(mail[0].text).toContain(task.id);
			expect(mail[0].text).toContain('exit 7');
			expect(mail[0].text).not.toContain('private');
			expect(steer!()).toEqual([]);
			on_event({ type: 'text', delta: 'followed up' });
		},
	);

	const { chat } = setup({ reply });
	chat.tasks.on_complete(completed.resolve);
	await chat.send('start');
	expect(chat.error).toBeUndefined();
	expect(chat.messages.at(-1)?.text).toBe('followed up');
	expect(reply).toHaveBeenCalledOnce();
	expect(chat.queue.items).toEqual([]);
});

test('switching removes queued wake-ups and stops live tasks before saving the old session', async () => {
	const { chat, services, stores } = setup({
		async reply({ on_task, signal }) {
			await on_task!(
				{ action: 'start', command: 'sleep 30', wake: true },
				signal,
			);
		},
	});

	const session = services.current_session();
	await chat.send('run');
	const [running] = chat.tasks.items;
	chat.queue_paused = () => true;
	chat.tasks.start({ command: 'echo ready', wake: true });
	await until(() => chat.queue.items.length === 1);
	services.new_session();
	expect(chat.tasks.items).toEqual([]);
	expect(() => chat.tasks.status(running.id)).toThrow('Unknown task');
	expect(
		stores.history.load('/project', session)?.[1].commands?.[0]
			.status,
	).toBe('stopped');
	expect(chat.queue.items).toEqual([]);
	expect(chat.messages).toEqual([]);
});

test('a transfer keeps its ID and place when a different task finishes', async () => {
	const { chat } = setup({ async reply() {} });
	const foreground = chat.run_bang('! sleep 30');
	const [first] = chat.tasks.foreground;
	const second = chat.tasks.start({ command: 'echo second' });
	expect(chat.tasks.items).toEqual([second]);
	expect(() => chat.tasks.status(first.id)).toThrow('Unknown task');
	chat.tasks.background(first.id);
	await foreground;
	await until(() => chat.tasks.status(second.id).status === 'done');
	expect(chat.tasks.foreground).toEqual([]);
	expect(
		chat.tasks.items.map(({ id, status }) => [id, status]),
	).toEqual([
		[first.id, 'running'],
		[second.id, 'done'],
	]);
});

test('branching does not leave a running card in a conversation with no matching task', async () => {
	const { chat, services } = setup({
		async reply({ on_task, signal }) {
			await on_task!(
				{ action: 'start', command: 'sleep 30' },
				signal,
			);
		},
	});

	await chat.send('run');
	services.branch_session(null);
	expect(chat.tasks.items).toEqual([]);
	expect(chat.messages[1].commands?.[0].status).toBe('stopped');
});
