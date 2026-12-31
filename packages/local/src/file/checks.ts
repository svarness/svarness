import { ToolFailure } from '@svarness/core';
import { expand_home, outside_root } from '@svarness/domain';
import { homedir } from 'node:os';
import { posix, relative, resolve } from 'node:path';

export const read_bytes = 1_048_576;

export function resolve_path(
	path: string,
	root: string,
	home = homedir(),
) {
	if (!path || path.includes('\0'))
		throw new ToolFailure(
			'Expected a path relative to the workspace, absolute, or starting with ~/.',
		);

	return resolve(root, expand_home(path, home));
}

export function has_control(
	text: string,
	allow_text_whitespace = false,
) {
	for (let i = 0; i < text.length; i++) {
		const code = text.charCodeAt(i);

		if (code >= 32 && code !== 127) continue;

		if (
			allow_text_whitespace &&
			(code === 9 || code === 10 || code === 12 || code === 13)
		)
			continue;

		return true;
	}

	return false;
}

export function writable_bytes(text: string) {
	if (!text.isWellFormed())
		throw new Error('Expected UTF-8 text, not binary data.');

	return Buffer.from(text, 'utf8');
}

export function invalid_path_chars(path: string) {
	return (
		path.includes(':') || path.includes('\\') || has_control(path)
	);
}

export const missing_error =
	'Path missing, inaccessible, or not a real file/directory.';

export const file_error = 'Expected a file path.';

export function file_locator(
	root: string,
	locate: (
		path: string,
		signal: AbortSignal,
	) => string | Promise<string>,
) {
	return async (path: string, signal: AbortSignal) => {
		const last = path.split('/').at(-1);

		if (!last || last === '.' || last === '..')
			throw new Error(file_error);
		const file = await locate(path, signal);

		if (file === root || file === '/') throw new Error(file_error);

		return file;
	};
}

export function inside(path: string, root: string) {
	return !outside_root(relative(root, path), posix.isAbsolute, '/');
}
