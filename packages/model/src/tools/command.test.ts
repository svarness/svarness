import { validate_tool_arguments, type ToolCall } from '@svarness/ai';
import type {
	CommandOutcome,
	CommandRequest,
	ContextStore,
	JsonValue,
	ReplyInput,
	ToolDisplay,
} from '@svarness/domain';
import { expect, test } from 'vite-plus/test';
import { tool_call, tool_reply } from '../test/tool-reply.ts';
import {
	command_output_schema,
	run_command_call,
} from './command.ts';

const call = (id: string, args: ToolCall['arguments']) =>
	tool_call(id, 'run_command', args);

async function run(
	calls: ToolCall[],
	ports: Pick<ReplyInput, 'on_command' | 'context' | 'hooks'> = {},
) {
	const { requests, events, results } = await tool_reply('Done.', {
		calls,
		...ports,
	});

	return {
		requests,
		events,
		results: results.map(([error, text]) => ({ error, text })),
	};
}

test('run_command is offered only with a command port, and says nothing of review or rules', async () => {
	const none = await run([]);

	expect(none.requests[0].tools ?? []).toEqual([]);

	const offered = await run([], {
		on_command: async () => ({ text: '', is_error: false }),
	});

	const tool = offered.requests[0].tools!.find(
		(t) => t.name === 'run_command',
	)!;

	expect(tool.description).toContain('bash -c');
	expect(tool.description).not.toMatch(
		/review|approv|edit mode|policy|rule|denylist/i,
	);
	expect(offered.requests[0].systemPrompt).toContain('run_command');
	expect(offered.requests[0].systemPrompt).not.toMatch(/declined/);
});

test('long commands have no default timeout and explicit timeouts can exceed ten minutes', async () => {
	const seen: CommandRequest[] = [];
	const long = 'echo ' + 'x'.repeat(20_000);

	const { results } = await run(
		[
			call('1', { command: long }),
			call('2', { command: 'false', timeout_seconds: 601.5 }),
		],
		{
			async on_command(request) {
				seen.push(request);

				return request.command === 'false'
					? { text: 'Exit code 1.', is_error: true }
					: { text: 'Exit code 0.\n\nok', is_error: false };
			},
		},
	);

	expect(seen).toEqual([
		{ command: long },
		{ command: 'false', timeout_seconds: 601.5 },
	]);
	expect(results).toEqual([
		{ error: false, text: 'Exit code 0.\n\nok' },
		{ error: true, text: 'Exit code 1.' },
	]);
});

test('the tool event keeps the executed exit code when a hook replaces output', async () => {
	const { results, events } = await run(
		[call('1', { command: 'exit 7' })],
		{
			on_command: async () => ({
				text: 'Exit code 7.',
				is_error: true,
				exit_code: 7,
			}),
			hooks: { after: async () => 'masked' },
		},
	);

	const codes = events
		.filter((e) => e.type === 'tool_end')
		.map((e) => e.detail?.exit_code);

	expect(results).toEqual([{ error: true, text: 'masked' }]);
	expect(codes).toEqual([7]);
});

test('empty command strings reach the shell unchanged', async () => {
	const commands: string[] = [];

	await run(
		[call('1', { command: '' }), call('2', { command: '   ' })],
		{
			async on_command({ command }) {
				commands.push(command);

				return { text: 'Exit code 0.', is_error: false };
			},
		},
	);
	expect(commands).toEqual(['', '   ']);
});

test('invalid arguments are refused without running anything', async () => {
	let ran = 0;

	const { results } = await run(
		[
			call('1', { command: 'ls', timeout_seconds: 0 }),
			call('2', { command: 'ls', timeout_seconds: 2_147_484 }),
			call('3', { command: 'ls', cwd: '/' }),
			call('4', {}),
		],
		{
			async on_command() {
				ran++;

				return { text: '', is_error: false };
			},
		},
	);

	expect(ran).toBe(0);
	expect(results.every((r) => r.error)).toBe(true);
	expect(results[0].text).toContain('Invalid run_command arguments');
});

test('without the sidecar the model keeps the runner page and log path', async () => {
	const text =
		'Exit code 0.\nFull output: /tmp/all.log\n\n' +
		'x'.repeat(12_000);

	const { results } = await run([call('1', { command: 'logs' })], {
		on_command: async () => ({
			text,
			unpaged_text: 'earlier output' + text,
			is_error: false,
		}),
	});

	expect(results[0].text).toBe(text);
});

test('a long command keeps the status and tail and saves only post-hook text', async () => {
	const captured: string[] = [];

	const context: ContextStore = {
		capture({ text }) {
			captured.push(text);

			return { id: 'src-1', bytes: text.length, lines: 4, chunks: 3 };
		},
		search: () => [],
		get: () => [],
	};

	const header = 'Exit code 1.\nFull output: /tmp/log\n\n';

	const output =
		header + 'private\n' + 'x'.repeat(8000) + '\nFAIL last';

	const { results } = await run(
		[call('1', { command: 'test' }), call('2', { command: 'pwd' })],
		{
			context,
			on_command: async ({ command }) =>
				command === 'test'
					? { text: output, is_error: true }
					: { text: 'Exit code 0.\n\n/work', is_error: false },
			hooks: {
				after: async (_, result) =>
					result.text.replace('private', 'masked'),
			},
		},
	);

	expect(captured).toEqual([output.replace('private', 'masked')]);
	expect(results[0].error).toBe(true);
	expect(results[0].text.startsWith(header)).toBe(true);
	expect(results[0].text).toContain('context source src-1');
	expect(results[0].text.endsWith(output.slice(-2048))).toBe(true);
	expect(results[0].text.length).toBeLessThan(2300);
	expect(results[1].text).toBe('Exit code 0.\n\n/work');
});

const facts = {
	output: 'line 1\n',
	exit_code: 1,
	timed_out: false,
	truncated: false,
	omitted: 0,
	duration_ms: 12,
};

async function direct(
	outcome: CommandOutcome,
	capture?: (data: JsonValue) => void,
) {
	const seen: string[] = [];
	const display: ToolDisplay = {};

	const result = await run_command_call(
		call('1', { command: 'ls' }),
		async () => outcome,
		{
			messages: [],
			on_event() {},
			signal: new AbortController().signal,
		},
		display,
		(name) => seen.push(name),
		capture,
	);

	return { result, seen, display };
}

test('a script gets the command’s facts while the model keeps the text', async () => {
	const captured: JsonValue[] = [];
	const text = 'Exit code 1.\n\nline 1\n';

	const { result, seen, display } = await direct(
		{ text, is_error: true, exit_code: 1, command_output: facts },
		(data) => captured.push(data),
	);

	expect(captured).toEqual([facts]);
	expect(result.content).toEqual([{ type: 'text', text }]);
	expect(result.isError).toBe(true);
	expect(display.exit_code).toBe(1);
	expect(seen).toEqual(['run_command']);
});

test('an outcome with no process result captures nothing', async () => {
	const captured: JsonValue[] = [];
	const text = 'Running the command failed: no shell';

	const { result } = await direct({ text, is_error: true }, (data) =>
		captured.push(data),
	);

	expect(captured).toEqual([]);
	expect(result.content).toEqual([{ type: 'text', text }]);
	expect(result.isError).toBe(true);
});

test('the declared facts survive the check a script’s data must pass', () => {
	const tool = {
		name: 'run_command',
		description: 'runs a command',
		parameters: command_output_schema,
	};

	const check = (data: ToolCall['arguments']) =>
		validate_tool_arguments(tool, {
			type: 'toolCall',
			id: 'one',
			name: 'run_command',
			arguments: data,
		});

	expect(check({ ...facts })).toEqual(facts);

	const timed_out = { ...facts, exit_code: null, timed_out: true };

	expect(check({ ...timed_out })).toEqual(timed_out);

	const saved = { ...facts, full_output_path: '/tmp/all.log' };

	expect(check({ ...saved })).toEqual(saved);

	const { exit_code: _, ...missing } = facts;

	expect(() => check({ ...missing })).toThrow(/exit_code/);
});
