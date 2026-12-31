import { outside_root } from '@svarness/domain';
import { execFile } from 'node:child_process';
import { lstatSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {
	basename,
	dirname,
	isAbsolute,
	relative,
	resolve,
	sep,
} from 'node:path';
import { workspace_env } from '../child-process.ts';

export type PathState =
	| 'clean'
	| 'missing'
	| 'temp'
	| 'dirty'
	| 'untracked'
	| 'ignored'
	| 'repo'
	| 'outside'
	| 'unknown';

export type GitProbe = {
	states(paths: readonly string[]): Promise<PathState[]>;
	dirty(): Promise<boolean>;
};

const timeout_ms = 2000;
const max_buffer = 4 * 1024 * 1024;

export const max_checked_paths = 64;

const expands = /[*?[\]$`{}()!\\]|^~/;

function git(cwd: string, args: readonly string[]) {
	return new Promise<string | undefined>((done) => {
		execFile(
			'git',
			[
				'--no-optional-locks',
				'--literal-pathspecs',
				'-c',
				'core.fsmonitor=false',
				'-C',
				cwd,
				...args,
			],
			{
				timeout: timeout_ms,
				maxBuffer: max_buffer,
				env: workspace_env({ LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0' }),
			},
			(error, stdout) => done(error ? undefined : stdout),
		);
	});
}

const real = (path: string) => {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
};

const exists = (path: string) => {
	try {
		lstatSync(path);

		return true;
	} catch {
		return false;
	}
};

const within = (parent: string, child: string) =>
	!outside_root(relative(parent, child), isAbsolute);

function in_temp(path: string) {
	const temp = real(tmpdir());

	return path !== temp && within(temp, path);
}

function status_entries(output: string) {
	const fields = output.split('\0').filter(Boolean);
	const entries: { code: string; path: string }[] = [];

	for (let i = 0; i < fields.length; i++) {
		const code = fields[i].slice(0, 2);
		entries.push({ code, path: fields[i].slice(3) });

		if (/[RC]/.test(code)) i++;
	}

	return entries;
}

const covers = (rel: string, entry: string) => {
	const path = entry.replace(/\/$/, '');

	return (
		path === rel ||
		path.startsWith(`${rel}/`) ||
		rel.startsWith(`${path}/`)
	);
};

function state_from(codes: readonly string[]): PathState | undefined {
	if (codes.includes('!!')) return 'ignored';

	if (codes.includes('??')) return 'untracked';

	return codes.length ? 'dirty' : undefined;
}

type Placed = { state: PathState } | { rel: string };

type Repo = { root: string; git_dir: string };

function place(path: string, cwd: string, repo?: Repo): Placed {
	if (!path || expands.test(path)) return { state: 'unknown' };
	const target = resolve(cwd, path);

	if (!exists(target)) return { state: 'missing' };
	const full = resolve(real(dirname(target)), basename(target));

	if (
		repo &&
		(within(full, repo.root) ||
			within(resolve(repo.root, '.git'), full) ||
			within(repo.git_dir, full))
	)
		return { state: 'repo' };

	if (!repo || !within(repo.root, full))
		return {
			state: isAbsolute(path) && in_temp(full) ? 'temp' : 'outside',
		};

	return { rel: relative(repo.root, full).split(sep).join('/') };
}

async function find_repo(cwd: string): Promise<Repo | undefined> {
	const out = await git(cwd, [
		'rev-parse',
		'--show-toplevel',
		'--absolute-git-dir',
	]);

	const [root, git_dir] = out?.trim().split('\n').map(real) ?? [];

	return root && git_dir ? { root, git_dir } : undefined;
}

async function states(cwd: string, paths: readonly string[]) {
	if (paths.length > max_checked_paths)
		return paths.map((): PathState => 'unknown');
	const repo = await find_repo(cwd);
	const placed = paths.map((path) => place(path, cwd, repo));
	const rels = placed.flatMap((p) => ('rel' in p ? [p.rel] : []));

	if (!repo || !rels.length)
		return placed.map((p) => ('state' in p ? p.state : 'unknown'));

	const [status, tracked] = await Promise.all([
		git(repo.root, [
			'status',
			'--porcelain=v1',
			'-z',
			'--ignored=matching',
			'--',
			...rels,
		]),
		git(repo.root, ['ls-files', '-z', '--', ...rels]),
	]);

	const entries = status_entries(status ?? '');
	const files = (tracked ?? '').split('\0').filter(Boolean);

	return placed.map((p): PathState => {
		if ('state' in p) return p.state;

		if (status === undefined || tracked === undefined)
			return 'unknown';

		const codes = entries
			.filter((e) => covers(p.rel, e.path))
			.map((e) => e.code);

		return (
			state_from(codes) ??
			(files.some((f) => covers(p.rel, f)) ? 'clean' : 'untracked')
		);
	});
}

export function git_probe(cwd: string): GitProbe {
	return {
		states: (paths) => states(cwd, paths),
		dirty: async () => {
			const out = await git(cwd, [
				'status',
				'--porcelain=v1',
				'--untracked-files=no',
			]);

			return out === undefined || out.trim() !== '';
		},
	};
}
