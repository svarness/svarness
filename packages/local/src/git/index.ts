import { git_env } from '@svarness/domain';
import { execFile } from 'node:child_process';

export type Git = (...args: string[]) => Promise<string>;

export function git_in(cwd: string, signal?: AbortSignal): Git {
	return (...args) =>
		new Promise((resolve, reject) => {
			execFile(
				'git',
				args,
				{
					cwd,
					signal,
					maxBuffer: 16_777_216,
					env: git_env(process.env),
				},
				(error, stdout, stderr) => {
					if (error)
						reject(new Error(stderr.trim() || error.message));
					else resolve(stdout);
				},
			);
		});
}
