import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import type { ExtensionJson, ExtensionJsonObject } from 'svarness';

export function serve(
	control: boolean,
	on_close: (error?: Error) => void,
) {
	const executable = process.env.SVARNESS_DESKTOP_BIN || 'desktop';

	const args = control
		? ['serve', '--pointer', '--keyboard']
		: ['serve'];

	const child = spawn(executable, args);
	const lines = createInterface({ input: child.stdout });
	const closed = Promise.withResolvers<void>();
	let stderr = '';
	let stopped: Error | undefined;
	let pending: PromiseWithResolvers<ExtensionJson> | undefined;
	let id = 0;

	function stop(error?: Error) {
		if (stopped) return closed.promise;
		stopped = error ?? new Error('Desktop session stopped.');
		pending?.reject(stopped);
		child.stdin.end();
		// The helper handles SIGINT during portal setup and releases held input.
		child.kill('SIGINT');
		on_close(error);

		return closed.promise;
	}

	child.stderr.setEncoding('utf8').on('data', (chunk) => {
		stderr += chunk;
	});
	child.on('error', (error: NodeJS.ErrnoException) => {
		void stop(
			error.code === 'ENOENT'
				? new Error(
						`Cannot find ${executable}. Install desktop on PATH or set SVARNESS_DESKTOP_BIN.`,
					)
				: error,
		);
	});
	child.on('close', (code, signal) => {
		closed.resolve();
		void stop(
			new Error(
				stderr.trim() || `Desktop exited (${signal ?? code}).`,
			),
		);
	});
	child.stdin.on('error', stop);
	lines.on('error', stop);
	lines.on('line', (line) => {
		if (stopped) return;

		try {
			const reply = JSON.parse(line);

			// A request that fails before decoding (e.g. too large) has a null id.
			if (
				pending &&
				(reply.id === id || reply.id === null) &&
				'error' in reply
			) {
				pending.reject(new Error(reply.error));
			} else if (pending && reply.id === id && 'result' in reply) {
				pending.resolve(reply.result);
			} else {
				return stop(new Error('Unexpected desktop response.'));
			}

			pending = undefined;
		} catch {
			void stop(new Error('Invalid response from desktop serve.'));
		}
	});

	// Keep a single action in flight so cancellation cannot leave queued input
	// in the helper's stdin, and a null-id error belongs to exactly one call.
	let tail = Promise.resolve();

	function request(action: ExtensionJsonObject, signal: AbortSignal) {
		const next = tail.then(async () => {
			if (stopped) throw stopped;
			signal.throwIfAborted();
			const line = JSON.stringify({ ...action, id: ++id });

			const cancel = () =>
				stop(new Error('Desktop action cancelled.'));

			signal.addEventListener('abort', cancel, { once: true });

			try {
				pending = Promise.withResolvers<ExtensionJson>();
				child.stdin.write(line + '\n');

				return await pending.promise;
			} finally {
				signal.removeEventListener('abort', cancel);
			}
		});

		tail = next.then(
			() => {},
			() => {},
		);

		return next;
	}

	return { request, stop };
}

export type Desktop = ReturnType<typeof serve>;
