import { execFile } from 'node:child_process';
import type { ExtensionJsonObject } from 'svarness';

export function rex(signal: AbortSignal, ...args: string[]) {
	return new Promise<string>((resolve, reject) => {
		signal.throwIfAborted();
		execFile(
			'rex',
			['--autostart=false', ...args],
			{
				signal,
				env: { ...process.env, REX_SERVER: undefined },
				// capture includes the terminal's scrollback.
				maxBuffer: Infinity,
			},
			(error, stdout, stderr) => {
				if (signal.aborted) return reject(signal.reason);

				// wait also exits non-zero for a failed child. The caller checks
				// its JSON payload, not the CLI exit code.
				if (!error || (args[0] === 'wait' && stdout))
					return resolve(stdout);

				if (error.code === 'ENOENT')
					return reject(
						new Error('Install the Rex CLI and put rex on PATH.'),
					);

				reject(new Error(stderr.trim() || error.message));
			},
		);
	});
}

export async function json(
	signal: AbortSignal,
	...args: string[]
): Promise<ExtensionJsonObject> {
	return JSON.parse(await rex(signal, ...args));
}

export function terminal(
	signal: AbortSignal,
	block_id: string,
	method: string,
	args: ExtensionJsonObject = {},
) {
	return json(
		signal,
		'api',
		'call',
		'-s',
		block_id,
		`com.superlogical.terminal.${method}`,
		JSON.stringify({ block_id, args }),
	);
}
