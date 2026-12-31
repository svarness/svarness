import { open_test_session } from '@svarness/app/test/session';
import { temp_folder, until } from '@svarness/domain/testing';
import { create_command_runner } from '@svarness/local';
import { expect, onTestFinished, test } from 'vite-plus/test';
import { render_app } from './test/app.ts';

async function shell_ui(width: number, hold?: Promise<void>) {
	const dir = temp_folder('svarness-bang-');
	const sent: string[] = [];

	const { chat, session, close } = open_test_session(
		{
			async reply({ messages, on_event }) {
				sent.push(messages.map((m) => m.text).join('\n'));

				if (hold && sent.length === 1) await hold;
				on_event({ type: 'text', delta: 'Model response' });
			},
		},
		undefined,
		create_command_runner({ cwd: dir }),
	);

	onTestFinished(close);
	const { services } = session;

	const ui = await render_app(chat, { width, height: 30, services });
	const keys = ui.mockInput;

	async function submit(text: string) {
		await keys.typeText(text);
		keys.pressEnter();
	}

	return { ui, keys, submit, sent, chat, services };
}

for (const width of [48, 120])
	test(`! shares output, !! stays local and Ctrl+O folds its card at ${width} columns`, async () => {
		const { ui, keys, submit, sent, chat, services } =
			await shell_ui(width);

		await submit('! echo $((20+22)) > result; cat result');
		await ui.waitForFrame(
			(frame) => frame.includes('42') && frame.includes('exit 0'),
		);
		await submit('!!cat result; echo $((90+9))');
		await ui.waitForFrame((frame) => frame.includes('99'));
		keys.pressKey('o', { ctrl: true });
		await ui.waitForFrame(
			(frame) => !frame.includes('99') && frame.includes('42'),
		);
		expect(sent).toEqual([]);
		const id = services.current_session();
		services.new_session();
		expect(chat.display_messages).toHaveLength(0);
		services.resume_session(id);
		expect(chat.display_messages).toHaveLength(1);
		await submit('explain');
		await ui.waitForFrame((frame) =>
			frame.includes('Model response'),
		);
		expect(sent[0]).toContain('42');
		expect(sent[0]).not.toContain('99');
		expect(sent[0]).not.toContain('!!');
	});

for (const width of [48, 120])
	test(`shell hints switch before Enter and clear with the prefix at ${width} columns`, async () => {
		const { ui, keys, sent } = await shell_ui(width);
		await keys.typeText('!');

		const shared = await ui.waitForFrame((frame) =>
			frame.includes('! Shell: shares output with model'),
		);

		expect(shared).toContain('Enter run   !! local only');
		await keys.typeText('!');

		const local = await ui.waitForFrame((frame) =>
			frame.includes('!! Shell: local only'),
		);

		expect(local).toContain('Enter run   ! share with model');
		keys.pressBackspace();
		await ui.waitForFrame((frame) =>
			frame.includes('shares output with model'),
		);
		keys.pressBackspace();
		await ui.waitForFrame(
			(frame) =>
				!frame.includes('Shell:') && frame.includes('Ask a question'),
		);
		expect(sent).toEqual([]);
	});

test('both prefixes run during a reply; Esc stops only the command', async () => {
	const hold = Promise.withResolvers<void>();
	onTestFinished(() => hold.resolve());

	const { ui, keys, submit, sent, chat } = await shell_ui(
		100,
		hold.promise,
	);

	await submit('first');
	await until(() => chat.phase === 'replying');
	await submit('!! printf $((120+3)); sleep 30');
	await ui.waitForFrame(
		(s) => s.includes('123') && s.includes('Esc stop command'),
	);
	await submit('! echo $((20+22)); exit 7');
	await ui.waitForFrame(
		(s) => s.includes('42') && s.includes('exit 7'),
	);
	expect(chat.queue.items).toEqual([]);
	keys.pressEscape();
	await ui.waitForFrame((s) => s.includes('Stopped'));
	expect(chat.phase).toBe('replying');
	await submit('why?');
	await until(() => chat.queue.items.length === 1);
	hold.resolve();
	await until(() => sent.length === 2);
	expect(sent[0]).toBe('first');
	expect(sent[1]).toContain('Model response');
	expect(sent[1]).toContain('exit code 7');
	expect(sent[1]).toContain('42');
	expect(sent[1]).not.toContain('sleep');
});

for (const width of [48, 120])
	test(`/tasks starts, inspects and cancels while the model replies at ${width} columns`, async () => {
		const hold = Promise.withResolvers<void>();
		onTestFinished(() => hold.resolve());

		const { ui, keys, submit, sent, chat, services } = await shell_ui(
			width,
			hold.promise,
		);

		await submit('first');
		await until(() => chat.phase === 'replying');
		await keys.typeText('/tas');
		keys.pressTab();
		await ui.waitForFrame(
			(s) => s.includes('start') && s.includes('wake'),
		);
		keys.pressTab();
		await submit('seq 100 180 | sed s/^/row-/; sleep 30');

		const start = await ui.waitForFrame(
			(s) => s.includes('/tasks 1 ') && s.includes('Started'),
		);

		const [task] = chat.tasks.items;
		expect(start).toContain(task.id);
		await submit('follow up');
		await until(() => chat.queue.items.length === 1);
		await submit('/tasks');

		const panel = await ui.waitForFrame(
			(s) =>
				s.includes('Shell tasks') &&
				s.includes('x cancel') &&
				s.includes('row-179'),
		);

		expect(panel).toMatch(/Running\s+\d+\.\d+s/);
		keys.pressKey('HOME');
		await ui.waitForFrame(
			(s) => s.includes('row-101') && !s.includes('row-179'),
		);
		keys.pressKey('END');
		await ui.waitForFrame((s) => s.includes('row-179'));
		keys.pressKey('x');
		await ui.waitForFrame((s) => s.includes('Stopped'));
		keys.pressEscape();

		const notice = await ui.waitForFrame(
			(s) => !s.includes('Shell tasks') && s.includes('Stopped'),
		);

		expect(notice).not.toContain('/tasks 1 ');
		expect(chat.phase).toBe('replying');
		hold.resolve();
		await until(() => sent.length === 2);
		expect(sent[1]).toContain('follow up');
		expect(sent[1]).not.toContain('seq');
		await until(() => chat.phase === 'idle');
		services.new_session();
		await ui.waitForFrame((s) => !s.includes('Stopped'));
	});

for (const prefix of ['!', '!!'])
	test(`/tasks transfers ${prefix} without holding up queued chat`, async () => {
		const { ui, keys, submit, sent, chat } = await shell_ui(80);
		await submit(prefix + ' echo $((100+23)); sleep 30');
		await ui.waitForFrame((s) => s.includes('123'));
		const [foreground] = chat.tasks.foreground;
		await submit('next');
		await until(() => chat.queue.items.length === 1);
		await submit('/tasks');

		const panel = await ui.waitForFrame((s) =>
			s.includes('b background'),
		);

		expect(panel.includes('w background + wake')).toBe(
			prefix === '!',
		);

		if (prefix === '!!') keys.pressKey('w');
		keys.pressKey('b');
		await ui.waitForFrame((s) => s.includes('x cancel'));
		keys.pressEscape();
		await ui.waitForFrame(
			(s) => s.includes('Model response') && s.includes('/tasks 1 '),
		);
		expect(chat.tasks.status(foreground.id)).toMatchObject({
			wake: false,
			status: 'running',
			output: foreground.output,
		});
		expect(sent[0].includes('123')).toBe(prefix === '!');
		chat.tasks.cancel(foreground.id);
	});

test('/tasks wake requests follow-up; a normal failed task only notifies the user', async () => {
	const { ui, keys, submit, sent, chat } = await shell_ui(80);
	await submit('/tasks start exit 7');
	await ui.waitForFrame(
		(s) => s.includes('Failed') && s.includes('exit 7'),
	);
	expect(sent).toEqual([]);
	await submit('/tasks wake echo ready');
	await ui.waitForFrame((s) => s.includes('Model response'));
	expect(sent).toHaveLength(1);
	const [awake, failed] = chat.tasks.items;
	expect(sent[0]).toContain(awake.id);
	await submit('/tasks');
	await ui.waitForFrame((s) => s.includes(awake.id + ' Ran exit 0'));
	keys.pressArrow('down');
	await ui.waitForFrame((s) =>
		s.includes(failed.id + ' Failed exit 7'),
	);
});

test('the footer opens a live model command and w backgrounds it without clearing the draft', async () => {
	const { chat, close } = open_test_session(
		{
			async reply({ on_command, on_event }) {
				await on_command!({
					command: 'printf $((300+21)); sleep 30',
				});
				on_event({ type: 'text', delta: 'Transferred' });
			},
		},
		undefined,
		create_command_runner({
			cwd: temp_folder('svarness-model-task-'),
		}),
	);

	onTestFinished(close);
	const ui = await render_app(chat);
	const keys = ui.mockInput;
	await keys.typeText('run it');
	keys.pressEnter();
	await until(() => !!chat.tasks.foreground[0]?.output);
	await keys.typeText('draft');

	const rows = (
		await ui.waitForFrame(
			(s) => s.includes('/tasks') && s.includes('draft'),
		)
	).split('\n');

	const row = rows.findIndex((line) => line.includes('/tasks'));
	await ui.mockMouse.click(rows[row].indexOf('/tasks'), row);
	await ui.waitForFrame(
		(s) => s.includes('w background + wake') && s.includes('321'),
	);
	keys.pressKey('w');
	await ui.waitForFrame((s) => s.includes('x cancel'));
	keys.pressEscape();
	await ui.waitForFrame(
		(s) => s.includes('Transferred') && s.includes('draft'),
	);
	expect(chat.tasks.items[0].wake).toBe(true);
	chat.tasks.cancel(chat.tasks.items[0].id);
});
