import { mkdtempDisposable, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
	replay_tree,
	run_git,
	staged_tree,
	type Checkout,
} from '../git.ts';
import { user_folder } from '../user-context.ts';

export const remove_user_files = (
	top: Checkout,
	env: Record<'GIT_INDEX_FILE', string>,
	signal?: AbortSignal,
) =>
	run_git(
		top,
		[
			'rm',
			'-r',
			'-q',
			'--cached',
			'--ignore-unmatch',
			'--',
			user_folder,
		],
		{ env, signal },
	);

// Fetch only the advertised HEAD, without updating any host refs or FETCH_HEAD.
async function fetch_tip(
	top: Checkout,
	bundle: Uint8Array,
	tip: string,
	signal?: AbortSignal,
) {
	await using dir = await mkdtempDisposable(
		join(tmpdir(), 'svarness-commits-'),
	);

	const file = join(dir.path, 'agent.bundle');
	await writeFile(file, bundle, { signal });

	const listing = await run_git(
		top,
		['bundle', 'list-heads', file, 'HEAD'],
		{ signal },
	);

	if (!/^[a-f0-9]+$/.test(tip) || listing.trim() !== `${tip} HEAD`)
		throw new Error('The sandbox HEAD changed during hand-back.');
	await run_git(
		top,
		[
			'-c',
			'transfer.fsckObjects=true',
			'-c',
			'fetch.fsckObjects=true',
			'-c',
			'core.hooksPath=/dev/null',
			'fetch',
			'-q',
			'--no-tags',
			'--no-write-fetch-head',
			'--no-recurse-submodules',
			'--no-auto-maintenance',
			file,
			'HEAD',
		],
		{ signal },
	);
}

// A different parent or tree changes the commit ID. Preserve the author,
// committer, dates and full message, not a signature over the old object.
async function rewrite(
	top: Checkout,
	id: string,
	tree: string,
	parents: string[],
	signal?: AbortSignal,
) {
	const info = await run_git(
		top,
		[
			'show',
			'-s',
			'--no-show-signature',
			'--format=format:%an%x00%ae%x00%aI%x00%cn%x00%ce%x00%cI%x00%B',
			id,
			'--',
		],
		{ signal },
	);

	const [author, email, date, committer, address, time, message] =
		info.split('\0');

	const env = {
		GIT_AUTHOR_NAME: author,
		GIT_AUTHOR_EMAIL: email,
		GIT_AUTHOR_DATE: date,
		GIT_COMMITTER_NAME: committer,
		GIT_COMMITTER_EMAIL: address,
		GIT_COMMITTER_DATE: time,
	};

	return (
		await run_git(
			top,
			[
				'-c',
				'commit.gpgsign=false',
				'commit-tree',
				tree,
				...parents.flatMap((p) => ['-p', p]),
			],
			{ env, input: message, signal },
		)
	).trim();
}

export async function import_commits(
	top: Checkout,
	bundle: Uint8Array,
	{
		baseline,
		head,
		tip,
	}: { baseline: string; head: string; tip: string },
	signal?: AbortSignal,
) {
	await fetch_tip(top, bundle, tip, signal);
	await run_git(top, ['merge-base', '--is-ancestor', baseline, tip], {
		signal,
	});
	const range = `${baseline}..${tip}`;

	// A force-added copy of the user's skills must not survive in an
	// intermediate commit, even if deleted before the final hand-back.
	const copied = await run_git(
		top,
		['rev-list', '--full-history', '-1', range, '--', user_folder],
		{ signal },
	);

	if (baseline === head && !copied) return tip;

	const history = await run_git(
		top,
		[
			'rev-list',
			'--topo-order',
			'--reverse',
			'--parents',
			range,
			'--',
		],
		{ signal },
	);

	// Walk parents first. Each tree is compared with the same baseline so
	// local edits cannot enter the branch through an intermediate commit.
	const rewritten = new Map([[baseline, head]]);

	for (const line of history.trim().split('\n')) {
		const [id, ...parents] = line.split(' ');
		let tree = id;

		if (copied)
			tree = await staged_tree(
				top,
				id,
				async (env) => {
					await remove_user_files(top, env, signal);
				},
				signal,
			);
		tree = await replay_tree(top, baseline, head, tree, signal);
		const next = parents.map((p) => rewritten.get(p) ?? p);
		rewritten.set(id, await rewrite(top, id, tree, next, signal));
	}

	return rewritten.get(tip)!;
}
