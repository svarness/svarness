import {
	spawn,
	spawnSync,
	type ChildProcessWithoutNullStreams,
} from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import type { Fields } from './fields.ts';
import type { McpTransport, TransportHandlers } from './transport.ts';

type Options = {
	command: string;
	args: string[];
	cwd: string;
	env: Record<string, string>;
};

// A command such as npx can be a wrapper. Own the process group, not
// just its leader, even if the host exits before closing its sessions.
const groups = process.platform !== 'win32';
const servers = new Set<number>();

function stop_tree(pid: number, signal: NodeJS.Signals) {
	if (!groups) {
		spawnSync('taskkill', ['/pid', String(pid), '/T', '/F'], {
			stdio: 'ignore',
			windowsHide: true,
		});

		return;
	}

	try {
		process.kill(-pid, signal);
	} catch {
		// The group may already have exited.
	}
}

function stop_all() {
	for (const pid of servers) stop_tree(pid, 'SIGKILL');
}

function track(child: ChildProcessWithoutNullStreams, pid: number) {
	if (!servers.size) process.once('exit', stop_all);
	servers.add(pid);
	child.once('exit', () => {
		// Descendants can hold the pipes open after their parent exits.
		if (groups) stop_tree(pid, 'SIGKILL');
		servers.delete(pid);

		if (!servers.size) process.off('exit', stop_all);
	});
}

export class StdioTransport implements McpTransport {
	readonly #options: Options;
	#child?: ChildProcessWithoutNullStreams;
	#closing?: Promise<void>;

	constructor(options: Options) {
		this.#options = options;
	}

	async start(handlers: TransportHandlers) {
		if (this.#child || this.#closing)
			throw new Error('MCP transport already used');
		const { command, args, cwd, env } = this.#options;

		const child = (this.#child = spawn(command, args, {
			cwd,
			env: { ...process.env, ...env },
			detached: groups,
			windowsHide: true,
		}));

		if (child.pid !== undefined) track(child, child.pid);

		const fail = (error: Error) => {
			if (this.#closing || child.pid === undefined) return;
			void this.close();
			handlers.close(error);
		};

		child.on('error', fail);
		child.stdin.on('error', fail);

		const stdout = createInterface({
			input: child.stdout,
			crlfDelay: Infinity,
		});

		const stderr = createInterface({
			input: child.stderr,
			crlfDelay: Infinity,
		});

		let detail = '';
		stderr.on('error', fail).on('line', (line) => {
			if (line.trim()) detail = line.trim();
		});
		stdout.on('error', fail).on('line', (line) => {
			if (this.#closing) return;
			let value: unknown;

			try {
				value = JSON.parse(line);
			} catch {
				// Some servers also log to stdout.
				return;
			}

			for (const item of Array.isArray(value) ? value : [value])
				handlers.message(item);
		});
		// 'close' follows the final stdout frame, unlike 'exit'.
		child.once('close', (code, signal) => {
			this.#child = undefined;
			fail(
				new Error(
					`MCP server exited (${signal ?? `code ${code}`})${detail ? `: ${detail}` : ''}`,
				),
			);
		});
		await once(child, 'spawn');
	}

	async send(message: Fields, signal?: AbortSignal) {
		signal?.throwIfAborted();
		const stdin = this.#child?.stdin;

		if (this.#closing || !stdin?.writable)
			throw new Error('MCP connection closed');
		const frame = `${JSON.stringify(message)}\n`;
		await new Promise<void>((resolve, reject) => {
			const abort = () => reject(signal?.reason);
			signal?.addEventListener('abort', abort, { once: true });
			stdin.write(frame, (error) => {
				signal?.removeEventListener('abort', abort);

				if (error) reject(error);
				else resolve();
			});
		});
	}

	close() {
		return (this.#closing ??= this.#stop());
	}

	async #stop() {
		const child = this.#child;

		if (!child) return;
		await new Promise<void>((resolve) => {
			const stop = (signal: NodeJS.Signals) => {
				if (child.pid && servers.has(child.pid))
					stop_tree(child.pid, signal);
			};

			// Let EOF shut down cooperative servers before escalating.
			const term = setTimeout(() => stop('SIGTERM'), 500);

			const kill = setTimeout(() => {
				stop('SIGKILL');
				child.stdin.destroy();
				child.stdout.destroy();
				child.stderr.destroy();
			}, 2500);

			child.once('close', () => {
				clearTimeout(term);
				clearTimeout(kill);
				resolve();
			});
			child.stdin.end();
		});
	}
}
