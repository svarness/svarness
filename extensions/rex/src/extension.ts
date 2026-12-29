import { resolve } from 'node:path';
import type {
	ExtensionCheckedTool,
	ExtensionJsonObject,
	HarnessApi,
} from 'svarness';
import { json, rex, terminal } from './cli.ts';

const block_id = {
	type: 'string',
	pattern: '^block:[0-9a-f-]+$',
	description:
		'Full Rex pane ID from rex_list or rex_open, not a Svarness conversation ID.',
} as const;

const list = {
	type: 'object',
	properties: {
		session: {
			type: 'string',
			pattern: '\\S',
			description:
				'Rex session ID or unique label. Omit to list sessions.',
		},
	},
	additionalProperties: false,
} as const;

const open = {
	type: 'object',
	properties: {
		name: {
			type: 'string',
			pattern: '^[^-]',
			description: 'Name for a new session.',
		},
		block_id,
		direction: {
			type: 'string',
			enum: ['right', 'left', 'above', 'below'],
		},
		cwd: {
			type: 'string',
			description: 'Defaults to the workspace.',
		},
		command: {
			type: 'string',
			pattern: '\\S',
			description: 'Shell command. Omit for an interactive shell.',
		},
		wake: {
			type: 'boolean',
			description:
				'Notify the hosting chat when the command ends so it can follow up.',
		},
	},
	additionalProperties: false,
} as const;

const read = {
	type: 'object',
	properties: {
		block_id,
		wait: {
			type: 'boolean',
			description:
				'Wait for the pane program to exit. Not for commands typed into an interactive shell.',
		},
		lines: {
			type: 'integer',
			minimum: 0,
			description:
				'Last lines to read. Defaults to 100. Zero reads all scrollback.',
		},
	},
	required: ['block_id'],
	additionalProperties: false,
} as const;

const send = {
	type: 'object',
	properties: {
		block_id,
		text: {
			type: 'string',
			description:
				'Literal input. Include a carriage return to press Enter.',
		},
	},
	required: ['block_id', 'text'],
	additionalProperties: false,
} as const;

function result(data: ExtensionJsonObject) {
	return { text: JSON.stringify(data), data };
}

const list_tool: ExtensionCheckedTool<typeof list> = {
	name: 'rex_list',
	description:
		'List local Rex sessions or the panes in one session. Ask which to use if names are ambiguous.',
	checked: true,
	parameters: list,
	async run({ session }, signal) {
		return result(
			session
				? await json(signal, 'block', 'ls', '-s', session, '--json')
				: await json(signal, 'ls', '--json'),
		);
	},
};

const read_tool: ExtensionCheckedTool<typeof read> = {
	name: 'rex_read',
	description:
		'Read Rex output, processes and program reports. last_exit describes only the pane program launched by Rex. Null means exit status unavailable; -1 means no exit code. Never infer success from idle state or scrollback.',
	checked: true,
	parameters: read,
	async run({ block_id, wait, lines = 100 }, signal) {
		if (wait) {
			const exit = await json(
				signal,
				'wait',
				'--json',
				'--',
				block_id,
			);

			if (!Number.isInteger(exit.exit_code))
				throw new Error('Rex pane ended without an exit status.');
		}

		const [process, status, output] = await Promise.all([
			terminal(signal, block_id, 'process'),
			terminal(signal, block_id, 'program_status'),
			rex(signal, 'capture', '-b', block_id, '--trim', '--unwrap'),
		]);

		const rows = output.replace(/\n$/, '').split('\n');

		return result({
			block_id,
			process,
			status,
			omitted_lines: lines ? Math.max(0, rows.length - lines) : 0,
			output: rows.slice(-lines).join('\n'),
		});
	},
};

const send_tool: ExtensionCheckedTool<typeof send> = {
	name: 'rex_send',
	description:
		'Send follow-up input to an existing Rex pane. Only confirms queuing. For a command with a verifiable exit status use rex_open instead.',
	checked: true,
	parameters: send,
	async run({ block_id, text }, signal) {
		const queued = await terminal(signal, block_id, 'write', {
			data: text,
		});

		return result({
			block_id,
			...queued,
			exit_status: 'unavailable',
		});
	},
};

export default function register(
	api: Pick<HarnessApi, 'cwd' | 'register_tools' | 'session'>,
) {
	const open_tool: ExtensionCheckedTool<typeof open> = {
		name: 'rex_open',
		description:
			'Open a persistent Rex session or split beside block_id. Returns immediately and keeps command output after exit. In chat, wake starts a background waiter; verify the result with rex_read because the waiter itself can fail. For a Live reply use rex_read with wait in this request.',
		checked: true,
		parameters: open,
		async run(
			{ name, block_id: anchor, direction, cwd, command, wake },
			signal,
		) {
			if (direction && !anchor)
				throw new Error('Choose a Rex block_id to split.');

			if (anchor && name)
				throw new Error('A split uses the existing session.');

			if (wake && !command)
				throw new Error('Provide a command to wait for.');

			const args = anchor
				? [
						'split',
						'-b',
						anchor,
						'--split',
						direction ?? 'right',
						'--focus=false',
					]
				: ['new', ...(name ? [name] : [])];

			args.push('--json', '--cwd', resolve(api.cwd, cwd ?? '.'));

			if (command)
				args.push('--keep-open', '--', 'sh', '-c', command);
			const created = await json(signal, ...args);

			const pane = Array.isArray(created.initial_windows)
				? created.initial_windows[0]
				: created;

			const id = new RegExp(block_id.pattern).exec(
				pane?.block_ids?.[0],
			)?.[0];

			if (!id)
				throw new Error(
					'Rex returned no usable pane ID. Check rex_list before retrying.',
				);
			const opened = { ...created, block_id: id };

			if (!wake) return result(opened);

			// Only the waiter belongs to Svarness. Stopping it leaves the pane running.
			try {
				const session = api.session(signal);

				if (!session) throw new Error('No active Svarness session.');

				const task = await session.tasks.start({
					command: `REX_SERVER= rex --autostart=false wait --json -- ${id}`,
					wake: true,
				});

				return result({ ...opened, task_id: task.id });
			} catch (error) {
				signal.throwIfAborted();

				return result({
					...opened,
					watch_error:
						error instanceof Error
							? error.message
							: 'Could not start the waiter.',
				});
			}
		},
	};

	api.register_tools([list_tool, open_tool, read_tool, send_tool]);
}
