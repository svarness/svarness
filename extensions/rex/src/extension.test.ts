import type { ExtensionJsonObject, ExtensionTool } from 'svarness';
import { expect, test, vi } from 'vite-plus/test';
import register from './extension.ts';

const cli = vi.hoisted(() =>
	vi.fn<
		(args: string[]) => {
			stdout?: string;
			stderr?: string;
			code?: number;
		}
	>(),
);

vi.mock('node:child_process', () => ({
	execFile(
		file: string,
		args: string[],
		options: { env: NodeJS.ProcessEnv },
		done: (...values: unknown[]) => void,
	) {
		expect(file).toBe('rex');
		expect(args.shift()).toBe('--autostart=false');
		expect(options.env.REX_SERVER).toBeUndefined();
		const { stdout = '', stderr = '', code = 0 } = cli(args);

		done(code ? { code } : null, stdout, stderr);
	},
}));

const block_id = 'block:01a2c341-ac90-7a00-804a-d1ce2779ec7b';

function setup() {
	cli.mockReset();
	const tools = new Map<string, ExtensionTool>();
	const start = vi.fn().mockResolvedValue({ id: 'watcher' });

	register({
		cwd: process.cwd(),
		session: vi.fn().mockReturnValue({ tasks: { start } }),
		register_tools(registered) {
			for (const tool of registered) tools.set(tool.name, tool);
		},
	});

	async function call(name: string, args: ExtensionJsonObject = {}) {
		const tool = tools.get(name)!;
		const result = await tool.run(args, new AbortController().signal);

		return JSON.parse(result.text);
	}

	return { call, start };
}

test('lists Rex sessions and panes, surfacing ambiguous labels and a missing server', async () => {
	const { call } = setup();
	const session_id = 'session:123';
	const sessions = [{ session_id, label: 'build' }];
	const blocks = [{ block_id, label: 'tests' }];

	cli
		.mockReturnValueOnce({ stdout: JSON.stringify({ sessions }) })
		.mockReturnValueOnce({ stdout: JSON.stringify({ blocks }) })
		.mockReturnValueOnce({
			code: 2,
			stderr: 'session target "build" is ambiguous',
		})
		.mockReturnValueOnce({
			code: 1,
			stderr: 'no Rex server is running',
		});
	expect(await call('rex_list')).toEqual({ sessions });
	expect(await call('rex_list', { session: session_id })).toEqual({
		blocks,
	});
	await expect(
		call('rex_list', { session: 'build' }),
	).rejects.toThrow('ambiguous');
	await expect(call('rex_list')).rejects.toThrow('no Rex server');
	expect(cli.mock.calls.map(([args]) => args)).toEqual([
		['ls', '--json'],
		['block', 'ls', '-s', session_id, '--json'],
		['block', 'ls', '-s', 'build', '--json'],
		['ls', '--json'],
	]);
});

test('only the waiter runs as a Svarness task, even for a fast failure', async () => {
	const { call, start } = setup();
	const command = `echo "$(pwd)"; exit 37`;
	const exit = { exit_code: 37 };

	cli.mockImplementation(([op, ...args]) => {
		if (op === 'split') {
			expect(args).toContain('block:abc');
			expect(args).toContain('--keep-open');
			expect(args.slice(-4)).toEqual(['--', 'sh', '-c', command]);

			return { stdout: JSON.stringify({ block_ids: [block_id] }) };
		}

		if (op === 'wait')
			return { code: 37, stdout: JSON.stringify(exit) };

		if (op === 'capture') return { stdout: 'older\ntest failed\n' };

		return {
			stdout: JSON.stringify(
				args.includes('com.superlogical.terminal.process')
					? { last_exit: exit }
					: { records: [] },
			),
		};
	});
	expect(
		await call('rex_open', {
			block_id: 'block:abc',
			command,
			wake: true,
		}),
	).toMatchObject({ block_id, task_id: 'watcher' });
	expect(start).toHaveBeenCalledWith({
		command: `REX_SERVER= rex --autostart=false wait --json -- ${block_id}`,
		wake: true,
	});
	expect(
		await call('rex_read', { block_id, wait: true, lines: 1 }),
	).toMatchObject({
		process: { last_exit: exit },
		output: 'test failed',
		omitted_lines: 1,
	});
});

test('a failed waiter leaves the new session addressable without starting it again', async () => {
	const { call, start } = setup();

	cli.mockReturnValue({
		stdout: JSON.stringify({
			session_id: 'session:abc',
			initial_windows: [{ block_ids: [block_id] }],
		}),
	});
	start.mockRejectedValue(new Error('Task unavailable'));
	expect(
		await call('rex_open', {
			name: 'tests',
			command: 'make',
			wake: true,
		}),
	).toMatchObject({
		block_id,
		session_id: 'session:abc',
		watch_error: 'Task unavailable',
	});
	expect(cli).toHaveBeenCalledTimes(1);
});

test('queued input, old scrollback and an idle shell cannot confirm either command succeeded', async () => {
	const { call } = setup();
	const output: string[] = [];

	cli.mockImplementation(([op, ...args]) => {
		if (op === 'capture') return { stdout: output.join('\n') };
		const request = JSON.parse(args.at(-1)!);
		expect(request.block_id).toBe(block_id);

		if (args.includes('com.superlogical.terminal.write')) {
			output.push(request.args.data);

			return { stdout: '{"bytes_written":24}' };
		}

		return {
			stdout: args.includes('com.superlogical.terminal.process')
				? '{"last_exit":null}'
				: '{"records":[]}',
		};
	});

	for (const tag of ['first', 'second']) {
		const text = `sh -c 'echo ${tag}; exit 37'\r`;

		expect(await call('rex_send', { block_id, text })).toMatchObject({
			block_id,
			exit_status: 'unavailable',
		});
		expect(await call('rex_read', { block_id })).toMatchObject({
			process: { last_exit: null },
			output: expect.stringContaining(text),
		});
	}
});

test('a pane closed during wait is not reported as a child exit or read from another pane', async () => {
	const { call } = setup();

	cli.mockReturnValue({
		code: 1,
		stderr: 'pane closed before reporting an exit',
	});
	await expect(
		call('rex_read', { block_id, wait: true }),
	).rejects.toThrow('pane closed');
	expect(cli).toHaveBeenCalledTimes(1);
});
