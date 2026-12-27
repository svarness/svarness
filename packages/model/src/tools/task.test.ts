import type {
	HookedCall,
	ReplyInput,
	ShellTask,
	ShellTaskRequest,
} from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';
import { run_call, tool_result_text } from './dispatch.ts';

const task: ShellTask = {
	id: 't1',
	command: 'test',
	cwd: '/w',
	status: 'running',
	started_at: 1,
	output: 'private',
	wake: true,
};

const outcome = {
	task,
	text: 'Task t1 running.\n\nprivate',
	is_error: false,
};

const start = { command: 'test', wake: true, timeout_seconds: 601 };

const calls = [
	tool_call('1', 'start_task', start),
	tool_call('2', 'task_status', { id: task.id }),
	tool_call('3', 'cancel_task', { id: task.id }),
];

const input: ReplyInput = {
	messages: [],
	signal: new AbortController().signal,
	on_event() {},
	on_task: async () => outcome,
};

test('only the task port offers task tools; direct calls get its text', async () => {
	const seen: ShellTaskRequest[] = [];

	const { results, requests } = await tool_reply('Done.', {
		calls,
		on_task: async (request) => {
			seen.push(request);

			return {
				...outcome,
				text: request.action + ': ' + outcome.text,
			};
		},
	});

	expect(requests[0].tools?.map((tool) => tool.name)).toEqual(
		calls.map((call) => call.name),
	);
	expect(requests[0].systemPrompt).toContain('wake: true');
	expect(requests[0].systemPrompt).toContain('end your turn');
	expect(seen).toEqual([
		{ action: 'start', ...start },
		{ action: 'status', id: 't1' },
		{ action: 'cancel', id: 't1' },
	]);
	expect(results).toEqual(
		seen.map(({ action }) => [false, action + ': ' + outcome.text]),
	);

	const other = await tool_reply('Done.', {
		on_command: async () => outcome,
	});

	expect(other.requests[0].systemPrompt).not.toContain('start_task');
	expect(other.requests[0].tools?.map((tool) => tool.name)).toEqual([
		'run_command',
	]);
});

test('invalid arguments and blocked background launches never reach the shell', async () => {
	const ran: unknown[] = [];

	const { results } = await tool_reply('Done.', {
		calls: [
			tool_call('a', 'start_task', { ...start, timeout_seconds: 0 }),
			tool_call('b', 'start_task', { ...start, wake: 'maybe' }),
			tool_call('c', 'task_status', { command: 'test' }),
			tool_call('d', 'cancel_task', { id: 't1', wake: true }),
			tool_call('e', 'run_command', { ...start }),
			tool_call('f', 'start_task', {
				...start,
				action: 'cancel',
			}),
			calls[0],
		],
		on_command: async (request) => {
			ran.push(request);

			return outcome;
		},
		on_task: async (request) => {
			ran.push(request);

			return outcome;
		},
		hooks: {
			before: async ({ name, input }) =>
				name === 'run_command' && !('wake' in input)
					? 'denied'
					: undefined,
		},
	});

	expect(ran).toEqual([]);
	expect(
		results
			.slice(0, -1)
			.every(([error, text]) => error && text.startsWith('Invalid')),
	).toBe(true);
	expect(results.at(-1)).toEqual([true, 'denied']);
});

test('command and task hooks cover every snapshot, including a transferred foreground command', async () => {
	for (const call of [
		...calls,
		tool_call('4', 'run_command', { command: 'test' }),
	]) {
		const before: HookedCall[] = [];
		const after: HookedCall[] = [];

		const { result, data } = await run_call(
			call,
			{
				...input,
				on_command: async () => outcome,
				script: true,
				hooks: {
					before: async (seen) => {
						before.push(seen);

						return undefined;
					},
					after: async (seen, { text }) => {
						after.push(seen);

						if (
							seen.name === 'run_command' &&
							seen.input.command === task.command
						)
							return 'masked';

						expect(text).toBe('masked');
					},
				},
			},
			() => {},
		);

		expect(data).toBeUndefined();
		expect(tool_result_text(result)).toBe('masked');
		expect(after.at(-1)).toBe(before[0]);

		if (call.name === 'start_task') {
			expect(before[1]).toEqual({
				name: 'run_command',
				input: { command: 'test', timeout_seconds: 601 },
			});
			expect(after[0]).toBe(before[1]);
		} else expect(before).toHaveLength(1);
	}
});

test('task_status saves only the masked output and shows the header and tail', async () => {
	const text = outcome.text + 'x'.repeat(4000) + 'end';
	const saved: unknown[] = [];

	const { results } = await tool_reply('Done.', {
		calls: [calls[1]],
		on_task: async () => ({
			...outcome,
			text: 'paged tail',
			unpaged_text: text,
		}),
		hooks: {
			after: async ({ name }, result) =>
				name === 'run_command'
					? result.text.replace('private', 'masked')
					: undefined,
		},
		context: {
			capture(source) {
				saved.push(source);

				return {
					id: 'src',
					bytes: source.text.length,
					lines: 3,
					chunks: 2,
				};
			},
			search: () => [],
			get: () => [],
		},
	});

	expect(saved).toEqual([
		{
			tool: 'task_status',
			summary: 'task_status',
			text: text.replace('private', 'masked'),
		},
	]);
	expect(results[0][1]).toMatch(
		/^Task t1 running\.\n\n.*context source src.*\nx+end$/,
	);
});

test('a foreground transfer gives a script the whole task, not a process result', async () => {
	const { data } = await run_call(
		tool_call('f', 'run_command', { command: 'test' }),
		{
			...input,
			on_command: async () => outcome,
			script: true,
		},
		() => {},
	);

	expect(data).toEqual(task);
});
