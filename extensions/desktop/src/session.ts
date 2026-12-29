import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { ExtensionJson, ExtensionJsonObject } from 'svarness';

function supports_linux_binary() {
	// SAFETY: Node reports glibcVersionRuntime in the diagnostic header on glibc builds.
	const { header } = process.report.getReport() as {
		header: { glibcVersionRuntime?: string };
	};

	const [major, minor] = (header.glibcVersionRuntime ?? '')
		.split('.')
		.map(Number);

	return major > 2 || (major === 2 && minor >= 34);
}

export function desktop_executable(
	directory: string,
	platform: NodeJS.Platform,
	arch: string,
) {
	const override = process.env.SVARNESS_DESKTOP_BIN;

	if (override) return override;

	if (
		arch !== 'x64' ||
		(platform !== 'linux' && platform !== 'win32')
	)
		return 'desktop';

	const path = join(
		directory,
		platform === 'linux' ? 'desktop.elf' : 'desktop.exe',
	);

	if (!existsSync(path)) return 'desktop';

	if (platform === 'linux' && !supports_linux_binary())
		return 'desktop';

	return path;
}

export function serve(
	control: boolean,
	on_close: (error?: Error) => void,
) {
	const executable = desktop_executable(
		import.meta.dirname,
		process.platform,
		process.arch,
	);

	const args = control
		? ['serve', '--pointer', '--keyboard']
		: ['serve'];

	const child = spawn(executable, args);
	const lines = createInterface({ input: child.stdout });
	const closed = Promise.withResolvers<void>();
	const lifetime = new AbortController();
	let stderr = '';
	let stopped: Error | undefined;
	let pending: PromiseWithResolvers<ExtensionJson> | undefined;
	let id = 0;

	function stop(error?: Error) {
		if (stopped) return closed.promise;
		stopped = error ?? new Error('Desktop session stopped.');
		lifetime.abort(stopped);
		pending?.reject(stopped);
		child.stdin.end();

		// SIGINT interrupts portal setup on Linux. Windows needs EOF to release held input.
		if (process.platform !== 'win32') child.kill('SIGINT');
		on_close(error);

		return closed.promise;
	}

	child.stderr.setEncoding('utf8').on('data', (chunk) => {
		stderr += chunk;
	});
	child.on('error', (error: NodeJS.ErrnoException) => {
		if (error.code !== 'ENOENT' && error.code !== 'EACCES')
			return stop(error);

		const recovery = process.env.SVARNESS_DESKTOP_BIN
			? 'Check or unset SVARNESS_DESKTOP_BIN.'
			: 'Bundled for Linux x64 (glibc 2.34+) and Windows x64. Reinstall @svarness/desktop, install desktop on PATH or set SVARNESS_DESKTOP_BIN to its absolute path.';

		void stop(
			new Error(
				`${error.message} on ${process.platform}-${process.arch}. ${recovery}`,
			),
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

	function request(
		action: ExtensionJsonObject,
		signal: AbortSignal,
		interrupt = true,
	) {
		const next = tail.then(async () => {
			if (stopped) throw stopped;
			signal.throwIfAborted();
			const line = JSON.stringify({ ...action, id: ++id });

			const cancel = () =>
				stop(new Error('Desktop action cancelled.'));

			// A borrower may discard its result but must drain the reply before
			// the manual session can send another action on the same pipe.
			if (interrupt)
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

	return {
		request,
		stop,
		signal: lifetime.signal,
		closed: closed.promise,
	};
}

export type Desktop = ReturnType<typeof serve>;
