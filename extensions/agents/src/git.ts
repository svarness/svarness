import { execFile } from 'node:child_process';
import type { HarnessApi } from 'svarness';

export type GitHelpers = Pick<
	HarnessApi['helpers'],
	'git_identity' | 'process_env' | 'error_text'
>;

export type Git = (...args: string[]) => Promise<string>;

export function git_in(
	cwd: string,
	{ process_env }: GitHelpers,
	command: 'git' | 'gh' = 'git',
): Git {
	return (...args) =>
		new Promise((resolve, reject) => {
			const env = process_env({
				base: 'workspace',
				set:
					command === 'git'
						? { GIT_TERMINAL_PROMPT: '0' }
						: { GH_PROMPT_DISABLED: '1' },
			});

			execFile(
				command,
				args,
				{
					cwd,
					env,
					...(command === 'git' && { maxBuffer: 16_777_216 }),
				},
				(error, stdout, stderr) => {
					if (error)
						reject(new Error(stderr.trim() || error.message));
					else resolve(stdout);
				},
			);
		});
}

export function ref_exists(here: Git, ref: string) {
	return here('rev-parse', '--verify', '--quiet', ref).then(
		() => true,
		() => false,
	);
}
