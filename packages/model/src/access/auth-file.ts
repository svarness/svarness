import { config_dir_parts } from '@svarness/domain';
import { randomUUID } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	constants,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
	type Stats,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import * as v from 'valibot';
import { lock_config } from '../file-lock.ts';

export class AuthFileError extends Error {}

export function default_auth_path(
	env: Record<string, string | undefined> = process.env,
) {
	return join(...config_dir_parts(homedir(), env), 'auth.json');
}

const stat = (path: string) =>
	lstatSync(path, { throwIfNoEntry: false });

function check_owner(path: string, stats: Stats, what: string) {
	if (stats.isSymbolicLink())
		throw new AuthFileError(
			`Refusing to use ${path}: the credential ${what} is a symbolic link.`,
		);
	const uid = process.getuid?.();

	if (uid !== undefined && stats.uid !== uid)
		throw new AuthFileError(
			`Refusing to use ${path}: the credential ${what} belongs to another user.`,
		);
}

function fix_mode(path: string, stats: Stats, mode: number) {
	if (process.platform === 'win32') return;

	if ((stats.mode & 0o777) !== mode) chmodSync(path, mode);
}

export function secure_auth_file(path: string) {
	const dir = dirname(path);

	if (!stat(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
	const dir_stats = stat(dir)!;
	check_owner(dir, dir_stats, 'directory');

	if (!dir_stats.isDirectory())
		throw new AuthFileError(
			`Refusing to use ${dir}: not a directory.`,
		);
	fix_mode(dir, dir_stats, 0o700);
	let file = stat(path);

	if (!file) {
		writeFileSync(path, '{}', { mode: 0o600, flag: 'wx' });
		file = stat(path)!;
	}

	check_owner(path, file, 'file');

	if (!file.isFile())
		throw new AuthFileError(`Refusing to use ${path}: not a file.`);
	fix_mode(path, file, 0o600);
}

// A fixed temporary path also locks the read-modify-write operation.
export function replace_with_temp_lock(
	path: string,
	temp: string,
	contents: () => string,
) {
	const fd = openSync(temp, 'wx', 0o600);

	try {
		try {
			writeFileSync(fd, contents());
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}

		renameSync(temp, path);
	} catch (error) {
		rmSync(temp, { force: true });
		throw error;
	}
}

// The caller owns the lock. Never expose a partially written credential set.
export function replace_private_file(path: string, text: string) {
	const temp = path + '.' + randomUUID() + '.tmp';
	replace_with_temp_lock(path, temp, () => text);

	if (process.platform === 'win32') return;
	const dir = openSync(dirname(path), 'r');

	try {
		fsyncSync(dir);
	} finally {
		closeSync(dir);
	}
}

export function read_private_text(path: string) {
	const bytes = readFileSync(path, {
		flag: constants.O_RDONLY | constants.O_NOFOLLOW,
	});

	return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function update_private_file(
	path: string,
	change: (text: string) => string,
) {
	// Refresh protocols can already own path.lock while persisting tokens.
	const release = lock_config(path + '.update');

	try {
		secure_auth_file(path);
		const current = read_private_text(path);
		const next = change(current);

		if (next !== current)
			replace_private_file(path, v.parse(v.string(), next));
	} finally {
		release();
	}
}

const secret_fields = v.fallback(
	v.object({
		key: v.optional(v.string()),
		access: v.optional(v.string()),
		refresh: v.optional(v.string()),
	}),
	{},
);

const credentials_schema = v.pipe(
	v.string(),
	v.parseJson(),
	v.record(v.string(), secret_fields),
);

export function stored_secrets(path: string): string[] {
	let json: string;

	try {
		json = readFileSync(path, 'utf8');
	} catch {
		return [];
	}

	const parsed = v.safeParse(credentials_schema, json);

	if (!parsed.success) return [];

	return Object.values(parsed.output).flatMap(
		({ key, access, refresh }) =>
			[key, access, refresh].filter((value) => value !== undefined),
	);
}
