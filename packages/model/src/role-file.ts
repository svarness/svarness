import { has_code } from '@svarness/core';
import { config_dir_parts } from '@svarness/domain';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export const default_role =
	"You are a coding assistant working in the user's project.";

export const role_path = () =>
	join(...config_dir_parts(homedir(), process.env), 'role.md');

export function read_role(path: string): string | undefined {
	try {
		return readFileSync(path, 'utf8');
	} catch (error) {
		if (has_code(error, 'ENOENT')) return undefined;
		throw error;
	}
}

export function save_role(
	path: string,
	text: string,
	create: boolean,
) {
	if (create) mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text, { flag: create ? 'wx' : 'w' });
}
