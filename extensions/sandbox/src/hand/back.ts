import type { Sandbox } from '../contracts.ts';
import { error_text, quote } from '../files.ts';
import {
	commit_index,
	repository_top,
	run_git,
	sandbox_git,
	type Checkout,
	type GitHelpers,
} from '../git.ts';
import { read_sandbox_file, shell_step } from '../transfer.ts';
import { import_commits, remove_user_files } from './commits.ts';
import type { HandIn } from './in.ts';

const max_transfer_bytes = 64 * 1024 * 1024;
const bundle_file = '.git/svarness-hand-back.bundle';
const patch_file = '.git/svarness-hand-back.patch';

type HandBackInput = {
	helpers: GitHelpers;
	repo: string;
	sandbox: Sandbox;
	hand_in: Pick<HandIn, 'head' | 'snapshot' | 'baseline'>;
	name: string;
	signal?: AbortSignal;
};

export type HandBack = {
	branch: string;
	commit: string;
	changed: boolean;
};

async function download_changes(
	top: Checkout,
	{ sandbox, hand_in, signal }: HandBackInput,
) {
	const { head, baseline } = hand_in;

	// Keep the transfer incremental even for a history-free sandbox. Its
	// baseline commit is new, but the host normally has its entire tree.
	const tree =
		baseline === head
			? undefined
			: (
					await run_git(
						top,
						['rev-parse', `${hand_in.snapshot}^{tree}`],
						{ signal },
					)
				).trim();

	const exclude = tree
		? `set -- "$base^@"; if [ "$(git rev-parse "$base^{tree}")" = ${quote(tree)} ]; then set -- "$@" "$base^{tree}"; fi`
		: 'set -- "$base"';

	const from = await shell_step(
		sandbox,
		[
			`base=${quote(baseline)}`,
			`tip=$(git rev-parse --verify HEAD)`,
			`if [ "$tip" != "$base" ] && git merge-base --is-ancestor "$base" "$tip"; then
			${exclude}
			${sandbox_git} bundle create -q ${bundle_file} HEAD --not "$@" && from=$tip
		else
			from=$base
		fi`,
			`${sandbox_git} add -A`,
			`${sandbox_git} -c diff.noprefix=false diff --cached --binary --full-index --no-renames --no-color --no-ext-diff "$from" > ${patch_file}`,
			'echo "$from"',
		].join(' && '),
		signal,
		'make the diff',
	);

	const read = (file: string) =>
		read_sandbox_file(
			sandbox,
			`${sandbox.root}/${file}`,
			max_transfer_bytes,
			signal,
		);

	const tip = from.trim();

	const bundle =
		tip === baseline ? undefined : await read(bundle_file);

	return { tip, bundle, patch: await read(patch_file) };
}

async function commit_patch(
	top: Checkout,
	patch: Uint8Array,
	{ helpers, name, signal }: HandBackInput,
	parent: string,
	snapshot: string,
) {
	const identity = await helpers.git_identity(top.cwd);

	return commit_index(
		top,
		{ parent, snapshot },
		`Changes from agent ${name}`,
		identity.args,
		async (env) => {
			await run_git(top, ['apply', '--cached', '--binary', '-'], {
				env,
				input: patch,
				signal,
			});
			await remove_user_files(top, env, signal);
		},
		signal,
	);
}

export async function hand_back(
	input: HandBackInput,
): Promise<HandBack> {
	const { sandbox, hand_in, name, signal } = input;
	const top = await repository_top(input.repo, input.helpers);
	const branch = `agents/${name}`;

	await run_git(top, ['check-ref-format', '--branch', branch]);

	const { tip, bundle, patch } = await download_changes(top, input);
	const { head, baseline } = hand_in;

	const parent = bundle
		? await import_commits(
				top,
				bundle,
				{ baseline, head, tip },
				signal,
			)
		: head;

	const snapshot = bundle ? tip : hand_in.snapshot;

	const commit = patch.length
		? await commit_patch(top, patch, input, parent, snapshot)
		: parent;

	await run_git(top, [
		'update-ref',
		`refs/heads/${branch}`,
		commit,
		'',
	]);

	return { branch, commit, changed: commit !== hand_in.head };
}

type Returned =
	| (HandBack & {
			ok: true;
			delete_error?: string;
	  })
	| {
			ok: false;
			error: string;
	  };

export async function return_changes(
	input: HandBackInput,
): Promise<Returned> {
	let returned: HandBack;

	try {
		returned = await hand_back(input);
	} catch (error) {
		return {
			ok: false,
			error: error_text(error),
		};
	}

	try {
		await input.sandbox.destroy();

		return { ok: true, ...returned };
	} catch (error) {
		return {
			ok: true,
			...returned,
			delete_error: error_text(error),
		};
	}
}
