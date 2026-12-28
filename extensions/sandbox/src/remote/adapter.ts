import { createHash, randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import type { WorkspaceAdapter, WorkspacePlace } from 'svarness';
import type { Sandbox } from '../contracts.ts';
import { run_script, script_command } from '../files.ts';
import { write_sandbox_file } from '../transfer.ts';
import {
	list_script,
	remove_script,
	resolve_script,
	swap_script,
} from './scripts.ts';

const shell_command =
	's=$(command -v bash || echo sh); exec "$s" -c "$1" 2>&1 < /dev/null';

const fingerprint = (text: string | null) =>
	text === null
		? '-'
		: createHash('sha256').update(text, 'utf8').digest('hex');

function exit_code(error: unknown) {
	if (error instanceof Error && 'exit_code' in error)
		return error.exit_code;
}

async function access<T>(run: () => Promise<T>, directory = false) {
	try {
		return await run();
	} catch (error) {
		const exit = exit_code(error);

		if (exit === 3)
			throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

		if (exit === 7)
			throw Object.assign(new Error('EISDIR'), { code: 'EISDIR' });

		if (directory && exit === 5)
			throw Object.assign(new Error('ENOTDIR'), { code: 'ENOTDIR' });
		throw error;
	}
}

export function sandbox_adapter(
	sandbox: Sandbox,
	place: WorkspacePlace,
): WorkspaceAdapter {
	async function swap(
		script: string,
		args: string[],
		signal: AbortSignal,
	) {
		try {
			await run_script(sandbox, script, args, signal);

			return 'applied' as const;
		} catch (error) {
			if (exit_code(error) === 9) return 'stale' as const;
			throw error;
		}
	}

	return {
		place,
		home: (signal) =>
			run_script(sandbox, 'printf %s "$HOME"', [], signal),
		read: (file, signal) =>
			access(async () => {
				const result = await sandbox.read_file(
					file,
					Number.MAX_SAFE_INTEGER,
					signal,
				);

				return result.content;
			}),
		header: (file, bytes, signal) =>
			access(async () => {
				const header = await run_script(
					sandbox,
					'[ -f "$1" ] || exit 0; head -c "$2" < "$1" | base64',
					[file, String(bytes)],
					signal,
				);

				return Buffer.from(header, 'base64');
			}),
		list: (directory, signal) =>
			access(async () => {
				const output = await run_script(
					sandbox,
					list_script,
					[directory],
					signal,
				);

				return output.split('\0').filter(Boolean);
			}, true),
		async resolve(file, signal) {
			try {
				return await run_script(
					sandbox,
					resolve_script,
					[file],
					signal,
				);
			} catch (error) {
				if (exit_code(error) === 5) return undefined;
				throw error;
			}
		},
		async write(file, before, bytes, signal) {
			const staged = posix.join(
				posix.dirname(file),
				`.svarness-${randomUUID()}.tmp`,
			);

			await write_sandbox_file(sandbox, staged, bytes, signal);

			return swap(
				swap_script,
				[file, staged, fingerprint(before)],
				signal,
			);
		},
		remove: (file, expected, signal) =>
			swap(remove_script, [file, fingerprint(expected)], signal),
		async run(command, { timeout_ms, signal, on_output }) {
			let streamed = false;

			const result = await sandbox.shell(
				script_command(shell_command, [command]),
				{
					signal,
					timeout_ms,
					on_output: (text) => {
						streamed = true;
						on_output(text);
					},
				},
			);

			const output = result.stdout + result.stderr;

			if (!streamed && output) on_output(output);

			return {
				exit_code: result.exit_code,
				timed_out: result.timed_out,
				output,
			};
		},
	};
}
