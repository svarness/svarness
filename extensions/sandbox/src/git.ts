import { spawn } from 'node:child_process';
import { mkdtempDisposable, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HarnessApi } from 'svarness';

export type GitHelpers = Pick<
	HarnessApi['helpers'],
	'git_identity' | 'inside' | 'process_env'
>;

export const sandbox_git =
	'git -c commit.gpgsign=false -c core.hooksPath=/dev/null';

export type Checkout = {
	cwd: string;
	process_env: GitHelpers['process_env'];
};

export type GitOptions = {
	input?: Uint8Array | string;
	env?: Record<string, string>;
	signal?: AbortSignal;
};

export function run_git(
	{ cwd, process_env }: Checkout,
	args: readonly string[],
	options: GitOptions = {},
): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', args, {
			cwd,
			env: process_env({ base: 'workspace', set: options.env }),
			stdio: ['pipe', 'pipe', 'pipe'],
			signal: options.signal,
		});

		const out: Buffer[] = [];
		const err: Buffer[] = [];

		child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
		child.once('error', reject);
		child.once('close', (code) => {
			if (code === 0) return resolve(Buffer.concat(out).toString());

			if (args[0] === 'merge-tree' && code === 1) {
				// With --name-only, stdout is the tree ID followed by conflicting paths.
				const [, ...paths] = Buffer.concat(out)
					.toString()
					.trim()
					.split('\n');

				return reject(
					new Error(
						`Could not separate the agent's edits from uncommitted changes at launch: ${paths.join(', ')}`,
					),
				);
			}

			reject(
				new Error(
					`git ${args[0]} failed: ${Buffer.concat(err).toString().trim() || `exit ${code}`}`,
				),
			);
		});
		child.stdin.on('error', () => {});
		child.stdin.end(options.input);
	});
}

export function ref_commit(top: Checkout, ref: string) {
	return run_git(top, [
		'rev-parse',
		'--verify',
		'--quiet',
		`${ref}^{commit}`,
	]).then(
		(sha) => sha.trim(),
		() => undefined,
	);
}

type Stage = (env: Record<'GIT_INDEX_FILE', string>) => Promise<void>;

export async function staged_tree(
	top: Checkout,
	snapshot: string,
	stage: Stage,
	signal?: AbortSignal,
) {
	await using folder = await mkdtempDisposable(
		join(tmpdir(), 'svarness-index-'),
	);

	const env = { GIT_INDEX_FILE: join(folder.path, 'index') };

	await run_git(top, ['read-tree', snapshot], { env, signal });
	await stage(env);

	return (await run_git(top, ['write-tree'], { env, signal })).trim();
}

// Apply just the changes since the snapshot to the committed checkout.
// Nothing from the sandbox is checked out or cherry-picked on the host.
export async function replay_tree(
	top: Checkout,
	snapshot: string,
	parent: string,
	tree: string,
	signal?: AbortSignal,
) {
	if (snapshot === parent) return tree;

	return (
		await run_git(
			top,
			[
				'merge-tree',
				'--write-tree',
				'--name-only',
				'--no-messages',
				`--merge-base=${snapshot}`,
				parent,
				tree,
			],
			{ signal },
		)
	).trim();
}

export async function commit_index(
	top: Checkout,
	{
		parent,
		snapshot = parent,
	}: { parent: string; snapshot?: string },
	message: string,
	author: readonly string[],
	stage: Stage,
	signal?: AbortSignal,
) {
	const staged = await staged_tree(top, snapshot, stage, signal);

	const tree = await replay_tree(
		top,
		snapshot,
		parent,
		staged,
		signal,
	);

	const original = await run_git(top, [
		'rev-parse',
		`${parent}^{tree}`,
	]);

	if (tree === original.trim()) return parent;

	const commit = await run_git(
		top,
		[...author, 'commit-tree', tree, '-p', parent, '-m', message],
		{ signal },
	);

	return commit.trim();
}

export async function repository_top(
	cwd: string,
	{ process_env }: GitHelpers,
): Promise<Checkout> {
	const root = await run_git({ cwd, process_env }, [
		'rev-parse',
		'--show-toplevel',
	]);

	return { cwd: await realpath(root.trim()), process_env };
}
