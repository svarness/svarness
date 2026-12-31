import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { git_output } from './git.ts';
import { cases_folder, outside_eval_root } from './paths.ts';

export type RecordedChange = {
	path: string;
	before: string | null;
	omitted?: boolean;
};

export type StartPatch = {
	commit: string;
	patch: Buffer;
	files: number;
	outside: string[];
	excluded: number;
	untracked: string[];
};

const forward = (path: string) => path.split(sep).join('/');

function repo_path(
	top: string,
	workspace: { given: string; real: string },
	path: string,
) {
	const abs = path.startsWith(workspace.given + sep)
		? join(workspace.real, path.slice(workspace.given.length))
		: resolve(workspace.real, path);

	const rel = relative(top, abs);

	return outside_eval_root(rel) ? undefined : forward(rel);
}

async function set_start_text(
	top: string,
	rel: string,
	before: string | null,
	env: Record<string, string>,
) {
	const literal = ['--literal-pathspecs'];

	if (before === null) {
		await git_output(
			top,
			[...literal, 'update-index', '--force-remove', '--', rel],
			{ env },
		);

		return;
	}

	const listed = await git_output(
		top,
		[...literal, 'ls-files', '-s', '-z', '--', rel],
		{ env },
	);

	const mode = /^(100755) /.exec(listed.toString())?.[1] ?? '100644';

	const sha = (
		await git_output(top, ['hash-object', '-w', '--stdin'], {
			env,
			input: before,
		})
	)
		.toString()
		.trim();

	await git_output(
		top,
		[
			...literal,
			'update-index',
			'--add',
			'--replace',
			'--cacheinfo',
			`${mode},${sha},${rel}`,
		],
		{ env },
	);
}

async function exclude_paths(
	top: string,
	cases: string,
	starts: Map<string, string | null>,
) {
	const count = starts.size;

	for (const path of starts.keys())
		if (path === cases || path.startsWith(`${cases}/`))
			starts.delete(path);

	if (starts.size) {
		const ignored = await git_output(
			top,
			['check-ignore', '-z', '--stdin'],
			{
				input: [...starts.keys()]
					.map((path) => `./${path}\0`)
					.join(''),
				allow_no_match: true,
			},
		);

		for (const path of ignored.toString().split('\0'))
			if (path) starts.delete(path.slice(2));
	}

	return count - starts.size;
}

async function stage_workspace(
	top: string,
	kept: string,
	env: Record<string, string>,
) {
	const paths = ['--', ':/', `:(exclude,top,literal)${kept}`];

	const list = [
		'ls-files',
		'-o',
		'--exclude-standard',
		'-z',
		...paths,
	];

	await git_output(top, ['add', '-u', ...paths], { env });
	const additions = await git_output(top, list, { env });

	if (!additions.length) return additions;
	await git_output(
		top,
		[
			'--literal-pathspecs',
			'add',
			'--pathspec-from-file=-',
			'--pathspec-file-nul',
		],
		{ env, input: additions },
	);

	return git_output(top, list);
}

export async function start_patch(
	workspace: string,
	changes: readonly RecordedChange[],
): Promise<StartPatch> {
	const given = workspace;
	const real = await realpath(workspace);

	const top = await git_output(real, ['rev-parse', '--show-toplevel'])
		.then((out) => realpath(out.toString().trim()))
		.catch(() => {
			throw new Error('This workspace is not in a git repository.');
		});

	const commit = await git_output(top, [
		'rev-parse',
		'--verify',
		'-q',
		'HEAD^{commit}',
	])
		.then((out) => out.toString().trim())
		.catch(() => {
			throw new Error('The repository has no commits yet.');
		});

	const starts = new Map<string, string | null>();
	const outside: string[] = [];

	for (const change of changes) {
		if (change.omitted)
			throw new Error(
				`${change.path} was changed, but its starting text was not kept.`,
			);
		const rel = repo_path(top, { given, real }, change.path);

		if (rel === undefined) outside.push(change.path);
		else if (!starts.has(rel)) starts.set(rel, change.before);
	}

	const kept = forward(relative(top, cases_folder(real)));
	const excluded = await exclude_paths(top, kept, starts);
	const dir = await mkdtemp(join(tmpdir(), 'svarness-start-'));
	const env = { GIT_INDEX_FILE: join(dir, 'index') };

	try {
		await git_output(top, ['read-tree', commit], { env });
		const others = await stage_workspace(top, kept, env);

		for (const [rel, before] of starts)
			await set_start_text(top, rel, before, env);

		const patch = await git_output(
			top,
			[
				'diff',
				'--cached',
				'--binary',
				'--no-renames',
				'--no-ext-diff',
				'--src-prefix=a/',
				'--dst-prefix=b/',
				commit,
			],
			{ env },
		);

		return {
			commit,
			patch,
			files: (patch.toString('latin1').match(/^diff --git /gm) ?? [])
				.length,
			outside,
			excluded,
			untracked: others
				.toString()
				.split('\0')
				.filter((path) => path && starts.get(path) !== null),
		};
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
