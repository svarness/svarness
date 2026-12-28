import type { WorkspaceResult } from 'svarness';
import { error_text } from './checked-tool.ts';
import type { BranchOutcome } from './checkout.ts';
import {
	git_in,
	ref_exists,
	type Git,
	type GitHelpers,
} from './git.ts';
import {
	is_agent_branch,
	worktree_commit_subject,
} from './worktree.ts';

type ReviewedBranch = Pick<WorkspaceResult, 'branch' | 'base'> & {
	diffstat?: string;
};

async function refusal(here: Git, { branch }: ReviewedBranch) {
	if (!is_agent_branch(branch))
		return `${branch} is not a branch an agent made.`;

	if (!(await ref_exists(here, `refs/heads/${branch}`)))
		return `The branch ${branch} is gone.`;

	return undefined;
}

async function base_of(here: Git, { branch, base }: ReviewedBranch) {
	if (base && (await ref_exists(here, `${base}^{commit}`)))
		return base;

	return (await here('merge-base', 'HEAD', branch)).trim();
}

const some_paths = (paths: string[]) =>
	paths.length > 4
		? `${paths.slice(0, 4).join(', ')} and ${paths.length - 4} more`
		: paths.join(', ');

const split_z = (text: string) => text.split('\0').filter(Boolean);

async function merge_refusal(here: Git, reviewed: ReviewedBranch) {
	if (await ref_exists(here, 'MERGE_HEAD'))
		return 'The checkout is in the middle of a merge. Finish or abort it first.';

	const staged = split_z(
		await here('diff', '--cached', '--name-only', '-z'),
	);

	if (staged.length)
		return `The checkout has staged changes (${some_paths(staged)}). Commit or unstage them first.`;

	const touched = new Set(
		split_z(
			await here(
				'diff',
				'--name-only',
				'-z',
				'--no-renames',
				await base_of(here, reviewed),
				reviewed.branch,
			),
		),
	);

	const dirty = split_z(
		await here(
			'status',
			'--porcelain',
			'-z',
			'--no-renames',
			'--untracked-files=all',
		),
	)
		.map((entry) => entry.slice(3))
		.filter((path) => touched.has(path));

	if (dirty.length)
		return `The checkout has uncommitted changes to files the branch changes (${some_paths(dirty)}). Commit or stash them first.`;

	return undefined;
}

export async function merge_branch(
	cwd: string,
	reviewed: ReviewedBranch,
	helpers: GitHelpers,
): Promise<BranchOutcome> {
	const here = git_in(cwd, helpers);
	const { branch } = reviewed;

	try {
		const reason =
			(await refusal(here, reviewed)) ??
			(await merge_refusal(here, reviewed));

		if (reason) return { ok: false, reason };

		const identity = await helpers.git_identity(cwd);

		try {
			await here(
				...identity.args,
				'-c',
				'commit.gpgsign=false',
				'merge',
				'--no-edit',
				branch,
			);
		} catch (error) {
			const conflicts = split_z(
				await here(
					'diff',
					'--name-only',
					'-z',
					'--diff-filter=U',
				).catch(() => ''),
			);

			await here('merge', '--abort').catch(() => {});

			return {
				ok: false,
				reason: conflicts.length
					? `The merge conflicts in ${some_paths(conflicts)}. The checkout is as it was, and ${branch} is unchanged.`
					: `git could not merge ${branch}: ${error_text(error)}`,
			};
		}

		const head = (await here('rev-parse', '--short', 'HEAD')).trim();

		const into = (
			await here('branch', '--show-current').catch(() => '')
		).trim();

		return {
			ok: true,
			text: [
				`Merged ${branch} into ${into || 'the checkout'} at ${head}.`,
				identity.note,
			]
				.filter(Boolean)
				.join(' '),
		};
	} catch (error) {
		return {
			ok: false,
			reason: error_text(error),
		};
	}
}

async function pull_request_fields(
	here: Git,
	reviewed: ReviewedBranch,
	task?: string,
) {
	const { branch, diffstat } = reviewed;
	const name = branch.slice('agents/'.length);
	const base = await base_of(here, reviewed);

	const log = await here(
		'log',
		'--reverse',
		'--format=%s',
		`${base}..refs/heads/${branch}`,
		'--',
	);

	const subject = log
		.split('\n')
		.find(
			(line) =>
				line &&
				line !== worktree_commit_subject(name) &&
				line !== `Changes from agent ${name}`,
		);

	// Keep gh's commit description, but not its multi-commit branch title.
	if (subject) return ['--fill', '--title', subject];

	if (!task) return ['--fill'];

	// GitHub titles are limited to 256 characters. Keep Unicode characters intact.
	const title = Array.from(task).slice(0, 256).join('');

	const body = diffstat
		?.split('\n')
		.map((line) => '    ' + line)
		.join('\n');

	return ['--title', title, '--body', body || title];
}

export async function publish_branch(
	cwd: string,
	reviewed: ReviewedBranch,
	helpers: GitHelpers,
	task?: string,
): Promise<BranchOutcome> {
	const here = git_in(cwd, helpers);
	const { branch } = reviewed;

	try {
		const reason = await refusal(here, reviewed);

		if (reason) return { ok: false, reason };
		const into = (await here('branch', '--show-current')).trim();

		const remote = (
			await here('config', `branch.${into}.remote`).catch(() => '')
		).trim();

		if (!remote)
			return {
				ok: false,
				reason: 'The current branch follows no remote.',
			};
		const gh = git_in(cwd, helpers, 'gh');
		await gh('repo', 'view', '--json', 'url');
		const fields = await pull_request_fields(here, reviewed, task);
		await here('push', remote, `refs/heads/${branch}`);

		const url = await gh(
			'pr',
			'create',
			...fields,
			'--head',
			branch,
			'--base',
			into,
		);

		return { ok: true, text: url.trim() };
	} catch (error) {
		return {
			ok: false,
			reason: error_text(error),
		};
	}
}
