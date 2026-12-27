import {
	max_output_chars,
	type ChatMessage,
	type ChatModel,
	type CommandOutcome,
	type CommandRunner,
	type ReplyInput,
} from '@svarness/domain';
import { until } from '@svarness/test-support';
import { expect, test, vi } from 'vite-plus/test';
import {
	commands_summary,
	Conversation,
	report_text,
	transcript_text,
} from './index.ts';
import { ShellTasks } from './shell-tasks.svelte.ts';

function run_command({
	runner,
	...flow
}: { runner: CommandRunner } & Parameters<ShellTasks['run']>[0]) {
	return new ShellTasks(runner).run(flow);
}

function fake_runner() {
	const ran: string[] = [];
	const timeouts: (number | undefined)[] = [];

	const runner: CommandRunner = {
		cwd: '/work',
		async run(command, { on_output, signal, timeout_ms }) {
			ran.push(command);
			timeouts.push(timeout_ms);

			if (command === 'hang')
				await new Promise((_, reject) =>
					signal.addEventListener('abort', () =>
						reject(new Error('stopped')),
					),
				);
			on_output('line 1\n');
			on_output('line 2\n');

			return {
				exit_code: command === 'false' ? 1 : 0,
				timed_out: command === 'slow',
				output: 'line 1\nline 2\n',
				omitted: 0,
			};
		},
	};

	return { runner, ran, timeouts };
}

function commanding(...commands: string[]) {
	const results: CommandOutcome[] = [];
	const inputs: ReplyInput[] = [];

	const model: ChatModel = {
		async reply(input) {
			inputs.push(input);

			for (const command of commands) {
				input.on_event({
					type: 'text',
					delta: `Running ${command}.`,
				});
				results.push(
					await input.on_command!({ command, timeout_seconds: 5 }),
				);
			}

			input.on_event({ type: 'text', delta: 'Done.' });
		},
	};

	return { model, results, inputs };
}

const ticks = () => new Promise((r) => setTimeout(r, 5));

function chat_for(
	commands: string[],
	suggest?: ChatModel['suggest'],
) {
	const { runner, ran, timeouts } = fake_runner();
	const { model, results, inputs } = commanding(...commands);

	const chat = new Conversation({
		model: { ...model, suggest },
		shell: runner,
	});

	return { chat, ran, timeouts, results, inputs };
}

test('shell commands do not call the model, even for suggestions, and only ! goes into the next request', async () => {
	const suggest = vi.fn(async () => 'again');
	const { chat, ran, inputs, timeouts } = chat_for([], suggest);

	await chat.run_bang('!! local-only');
	await chat.run_bang('!false');
	await ticks();
	expect(ran).toEqual(['local-only', 'false']);
	expect(timeouts).toEqual([undefined, undefined]);
	expect(inputs).toHaveLength(0);
	expect(suggest).not.toHaveBeenCalled();
	expect(chat.display_messages).toHaveLength(2);
	expect(transcript_text(chat.display_messages[0])).toBe('');
	await chat.send('explain');
	expect(inputs[0].messages).toHaveLength(2);
	expect(inputs[0].messages[0].text).toContain('exit code 1');
	expect(inputs[0].messages[0].text).toContain('line 1\nline 2');
	expect(JSON.stringify(inputs[0].messages)).not.toContain(
		'local-only',
	);
	chat.dispose();
});

test('a shared command does not count as delivery of a failed queued prompt', async () => {
	const { runner } = fake_runner();
	const reply = Promise.withResolvers<void>();

	const chat = new Conversation({
		model: { reply: () => reply.promise },
		shell: runner,
	});

	chat.enqueue('retry me');
	await until(() => chat.phase === 'replying');
	await chat.run_bang('! ls');
	reply.reject(new Error('offline'));
	await until(() => chat.queue.items.length === 1);
	expect(chat.queue.items[0].text).toBe('retry me');
	expect(chat.messages.map((m) => m.text)).toEqual(['! ls']);
	chat.dispose();
});

test('commands run independently and queued chat stays literal', async () => {
	const { chat, ran, inputs } = chat_for([]);
	const running = chat.run_bang('!!hang');
	await chat.run_bang('! slow');
	expect(chat.phase).toBe('shell');
	chat.enqueue('!!literal');
	chat.stop();
	await running;
	expect(chat.phase).toBe('idle');
	await until(() => inputs.length === 1);
	expect(ran).toEqual(['hang', 'slow']);
	expect(chat.display_messages[0].commands?.[0].status).toBe(
		'stopped',
	);
	expect(inputs[0].messages[0].text).toContain('timed out');
	expect(inputs[0].messages.at(-1)?.text).toBe('!!literal');
	chat.dispose();
});

test('codemode masks source and result, leaving only a note in transcript text and no shell telemetry', async () => {
	const chat = new Conversation({
		redact: (text) => text.replaceAll('secret', 'masked'),
		model: {
			async reply({ on_event }) {
				on_event({ type: 'text', delta: 'Before.' });
				on_event({
					type: 'tool_end',
					name: 'codemode',
					call_id: 'one',
					started_at: 2,
					ended_at: 9,
					is_error: true,
					result_bytes: 6,
					detail: {
						arguments: JSON.stringify({ code: 'throw "secret"' }),
						script: 'throw "secret"',
						output: 'secret',
					},
				});
				on_event({ type: 'text', delta: 'After.' });
			},
		},
	});

	await chat.send('go');
	const reply = chat.messages[1];

	expect(reply.commands).toMatchObject([
		{
			tool: 'codemode',
			script: 'throw "masked"',
			output: 'masked',
			exit_code: 1,
		},
	]);
	expect(reply.telemetry?.commands).toBeUndefined();
	expect(reply.telemetry?.tools).toHaveLength(1);
	expect(JSON.stringify(reply)).not.toContain('secret');
	expect(transcript_text(reply)).toBe(
		'Before.\n\n_Codemode failed._\n\nAfter.',
	);
	expect(report_text(reply)).not.toContain('masked');
});

test.each([false, true])(
	'expandable tool results stay on the original reply (steered: %s)',
	async (steered) => {
		const name = 'catalog_lookup';

		const chat = new Conversation({
			redact: (text) => text.replaceAll('secret', 'masked'),
			model: {
				async reply({ on_event, steer }) {
					for (const [call_id, output] of [
						['failed', 'secret error'],
						['retry', 'secret' + 'x'.repeat(max_output_chars)],
					]) {
						on_event({
							type: 'tool_end',
							name,
							call_id,
							started_at: 2,
							ended_at: 9,
							is_error: call_id === 'failed',
							result_bytes: output.length,
							detail: {
								arguments: '{"query":"private"}',
								output,
								expandable: true,
							},
						});
					}

					await Promise.resolve();
					steer?.();
					on_event({ type: 'text', delta: 'Done.' });
				},
			},
		});

		const sent = chat.send('search');

		if (steered) chat.enqueue('follow up', [], 'steer');
		await sent;
		const reply = chat.messages[1];
		expect(reply.commands).toMatchObject([
			{
				tool: name,
				command: name,
				exit_code: 1,
				output: 'masked error',
			},
			{
				tool: name,
				command: name,
				exit_code: 0,
				output: expect.stringMatching(/^masked/),
			},
		]);
		expect(reply.commands?.[1].output).toHaveLength(max_output_chars);
		expect(reply.telemetry?.commands).toBeUndefined();
		expect(reply.telemetry?.tools).toHaveLength(2);
		expect(JSON.stringify(reply)).not.toMatch(/secret|private/);
		expect(
			transcript_text(reply).split('\n').filter(Boolean),
		).toEqual([
			`_Failed \`${name}\`._`,
			`_Ran \`${name}\`._`,
			...(steered ? [] : ['Done.']),
		]);

		if (steered) expect(chat.messages[3].text).toBe('Done.');
		chat.dispose();
	},
);

test('commands run at once and show in the reply', async () => {
	const { chat, ran, results, timeouts } = chat_for(['ls', 'false']);

	await chat.send('look');
	expect(ran).toEqual(['ls', 'false']);
	expect(timeouts).toEqual([5000, 5000]);
	expect(
		results.map(({ text, is_error, exit_code }) => ({
			text,
			is_error,
			exit_code,
		})),
	).toEqual([
		{
			text: 'Exit code 0.\n\nline 1\nline 2\n',
			is_error: false,
			exit_code: 0,
		},
		{
			text: 'Exit code 1.\n\nline 1\nline 2\n',
			is_error: true,
			exit_code: 1,
		},
	]);

	const reply = chat.messages[1];

	expect(
		reply.commands?.map((c) => [c.command, c.status, c.exit_code]),
	).toEqual([
		['ls', 'done', 0],
		['false', 'done', 1],
	]);
	expect(reply.commands?.[0].cwd).toBe('/work');
	expect(reply.text).toContain('::command(index=0)');
	expect(reply.text).toContain('::command(index=1)');
	expect(chat.can_run).toBe(true);
});

test('stopping the turn stops a running command', async () => {
	const running = chat_for(['hang']);
	const busy = running.chat.send('wait');
	await ticks();
	expect(running.chat.messages[1].commands?.[0].status).toBe(
		'running',
	);
	running.chat.stop();
	await busy;
	expect(running.chat.messages[1].commands?.[0].status).toBe(
		'stopped',
	);
	expect(running.chat.messages[1].text).toContain('_Stopped._');
});

test('a timed-out command is marked and reported', async () => {
	const { chat, results } = chat_for(['slow']);

	await chat.send('wait');
	expect(chat.messages[1].commands?.[0].status).toBe('timed_out');
	expect(results[0].is_error).toBe(true);
	expect(results[0].text).toContain('Timed out');
});

test('telemetry keeps the command, status, exit code and timing, not output', async () => {
	const { chat } = chat_for(['ls']);

	await chat.send('look');
	const [record] = chat.messages[1].telemetry?.commands ?? [];

	expect(record).toMatchObject({
		command: 'ls',
		status: 'done',
		exit_code: 0,
	});
	expect(record.ended_at).toBeGreaterThanOrEqual(record.started_at);
	expect(Object.keys(record).sort()).toEqual([
		'command',
		'ended_at',
		'exit_code',
		'started_at',
		'status',
	]);
});

test('transcripts note commands in place and restore their markers', async () => {
	const { chat } = chat_for(['ls', 'false']);

	await chat.send('look');
	const text = transcript_text(chat.messages[1]);

	expect(text).toContain('_Ran `ls`: exit code 0._');
	expect(text).toContain('_Ran `false`: exit code 1._');
	expect(text).not.toContain('::command');
	expect(text.indexOf('Running false')).toBeLessThan(
		text.indexOf('Ran `false`'),
	);

	expect(
		transcript_text({
			role: 'assistant',
			text: 'Hi\n\n::command(index=7)\n',
			commands: [],
		}).trim(),
	).toBe('Hi');

	const saved = chat.messages.map((m) => ({
		...JSON.parse(JSON.stringify(m)),
		text: transcript_text(m),
	}));

	const restored = new Conversation({ model: commanding().model });
	restored.restore(saved);
	expect(restored.messages[1].text).toContain('::command(index=0)');
	expect(restored.messages[1].text).toContain('::command(index=1)');
	expect(restored.messages[1].commands?.length).toBe(2);
});

test('live output reaches the reply while the command runs', async () => {
	let release = () => {};

	const runner: CommandRunner = {
		cwd: '/work',
		async run(_, { on_output }) {
			on_output('partial\n');
			await new Promise<void>((r) => (release = r));

			return {
				exit_code: 0,
				timed_out: false,
				output: 'partial\nend\n',
				omitted: 0,
			};
		},
	};

	const chat = new Conversation({
		model: commanding('watch').model,
		shell: runner,
	});

	const sent = chat.send('go');
	await new Promise((r) => setTimeout(r, 150));
	expect(chat.messages[1].commands?.[0].output).toBe('partial\n');
	release();
	await sent;
	expect(chat.messages[1].commands?.[0].output).toBe(
		'partial\nend\n',
	);
});

test('the model gets the status and the end of long output; the card keeps its colours', async () => {
	const output =
		Array.from({ length: 3000 }, (_, i) => `ok ${i}\n`).join('') +
		'\u001b[31mFAIL\u001b[0m last\n';

	const outcome = async (full_output_path?: string) => {
		const reply: ChatMessage = { role: 'assistant', text: '' };

		const { text, unpaged_text } = await run_command({
			runner: {
				cwd: '/work',
				run: async () => ({
					exit_code: 1,
					timed_out: false,
					output,
					omitted: 0,
					...(full_output_path && { full_output_path }),
				}),
			},
			reply,
			request: { command: 'npm test' },
			signal: new AbortController().signal,
		});

		expect(reply.commands![0].output).toContain('\u001b[31mFAIL');

		return { text, unpaged_text };
	};

	const saved = await outcome('/tmp/all.log');
	expect(saved.text).toMatch(
		/^Exit code 1\.\nShowing the last 2000 lines\.\nFull output: \/tmp\/all\.log\n\nok 1001\n/,
	);
	expect(saved.text.endsWith('FAIL last\n')).toBe(true);

	for (const { unpaged_text } of [saved, await outcome()]) {
		expect(unpaged_text).toContain('ok 0\n');
		expect(unpaged_text).not.toContain('Showing the last');
		expect(unpaged_text?.endsWith('FAIL last\n')).toBe(true);
	}
});

test('a script gets the command’s own facts, without the notes written for the model', async () => {
	const reply: ChatMessage = { role: 'assistant', text: '' };
	const output = 'ok\n\u001b[31mFAIL\u001b[0m last\n';

	const outcome = await run_command({
		runner: {
			cwd: '/work',
			async run() {
				await new Promise((r) => setTimeout(r, 25));

				return {
					exit_code: 2,
					timed_out: false,
					output,
					omitted: 7,
					full_output_path: '/tmp/all.log',
				};
			},
		},
		reply,
		request: { command: 'npm test' },
		signal: new AbortController().signal,
	});

	expect(outcome.command_output).toEqual({
		output,
		exit_code: 2,
		timed_out: false,
		truncated: true,
		omitted: 7,
		duration_ms: expect.any(Number),
		full_output_path: '/tmp/all.log',
	});
	expect(outcome.command_output?.duration_ms).toBeGreaterThanOrEqual(
		20,
	);
	expect(outcome.is_error).toBe(true);
	expect(outcome.text.startsWith('Exit code 2.\n')).toBe(true);
	expect(outcome.text).toContain(
		'The first 7 characters are not included here.',
	);
	expect(outcome.text).toContain('FAIL last');
	expect(reply.commands?.[0].output).toContain('\u001b[31mFAIL');
});

test('a timed-out command still hands a script its numbered facts', async () => {
	const reply: ChatMessage = { role: 'assistant', text: '' };

	const outcome = await run_command({
		runner: {
			cwd: '/work',
			async run() {
				return {
					exit_code: null,
					timed_out: true,
					output: 'partial\n',
					omitted: 0,
					full_output_error: 'disk full',
				};
			},
		},
		reply,
		request: { command: 'sleep 9' },
		signal: new AbortController().signal,
	});

	expect(outcome.command_output).toEqual({
		output: 'partial\n',
		exit_code: null,
		timed_out: true,
		truncated: false,
		omitted: 0,
		duration_ms: expect.any(Number),
		full_output_error: 'disk full',
	});
	expect(reply.commands?.[0].status).toBe('timed_out');
});

test('a command that never produced a result leaves a script nothing to read', async () => {
	const reply: ChatMessage = { role: 'assistant', text: '' };

	const outcome = await run_command({
		runner: {
			cwd: '/work',
			async run() {
				throw new Error('spawn failed');
			},
		},
		reply,
		request: { command: 'nope' },
		signal: new AbortController().signal,
	});

	expect(outcome.command_output).toBeUndefined();
	expect(outcome.text).toContain('spawn failed');
	expect(outcome.is_error).toBe(true);
	expect(reply.commands?.[0].status).toBe('failed');
});

const past = {
	cwd: '/work',
	output: '',
	status: 'done' as const,
	exit_code: 0,
};

test('a report keeps the written text and drops every command marker', () => {
	const text =
		'::command(index=0)\n\n::command(index=1)\n\nFindings.\n\n::command(index=2)\n\nMore.';

	const commands = [0, 1, 2].map((i) => ({
		...past,
		command: `cmd ${i}`,
	}));

	expect(report_text({ role: 'assistant', text, commands })).toBe(
		'Findings.\n\nMore.',
	);
});

test('the summary counts commands and those that did not exit 0, and is empty for none', () => {
	expect(commands_summary(undefined)).toBe('');
	expect(commands_summary([{ ...past, command: 'a' }])).toBe(
		'1 command run',
	);
	expect(
		commands_summary([
			{ ...past, command: 'a' },
			{ ...past, command: 'b', exit_code: 2 },
			{ ...past, command: 'c', status: 'timed_out' },
		]),
	).toBe('3 commands run, 2 failed');
});

test('a user message with commands reaches the model as its text and a count, and restores with them', () => {
	const message = {
		role: 'user' as const,
		text: 'Findings.',
		commands: [{ ...past, command: 'secret-name' }],
	};

	const sent = transcript_text(message);

	expect(sent).toContain('Findings.');
	expect(sent).toContain('1 command run');
	expect(sent).not.toContain('secret-name');

	const chat = new Conversation({ model: { async reply() {} } });
	chat.restore([message]);
	expect(chat.messages[0].commands?.[0].command).toBe('secret-name');
	chat.dispose();
});

test('a command saved as declined or blocked still loads and is noted', () => {
	const chat = new Conversation({ model: { async reply() {} } });

	chat.restore([
		{ role: 'user', text: 'go' },
		{
			role: 'assistant',
			text: '',
			commands: [
				{
					command: 'git push',
					cwd: '/work',
					status: 'declined',
					output: '',
				},
				{
					command: 'rm -rf x',
					cwd: '/work',
					status: 'blocked',
					output: '',
				},
			],
		},
	]);

	const text = transcript_text(chat.messages[1]);

	expect(text).toContain('Declined command `git push`.');
	expect(text).toContain('Command `rm -rf x` was blocked by a rule.');
	chat.dispose();
});
