import { git_env } from '@svarness/domain';
import { spawn } from 'node:child_process';

export function git_output(
	cwd: string,
	args: readonly string[],
	options: {
		env?: Readonly<Record<string, string>>;
		input?: string | Buffer;
		allow_no_match?: boolean;
	} = {},
): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', args, {
			cwd,
			env: { ...git_env(process.env), ...options.env },
			stdio: ['pipe', 'pipe', 'pipe'],
		});

		const out: Buffer[] = [];
		const err: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
		child.once('error', reject);

		child.once('close', (code) =>
			code === 0 || (options.allow_no_match && code === 1)
				? resolve(Buffer.concat(out))
				: reject(
						new Error(
							Buffer.concat(err).toString('utf8').trim() ||
								`git ${args[0]} exited with ${code}`,
						),
					),
		);

		child.stdin.on('error', () => undefined);
		child.stdin.end(options.input);
	});
}
