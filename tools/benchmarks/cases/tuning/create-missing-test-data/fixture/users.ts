import { readFileSync } from 'node:fs';

export type User = { name: string; active: boolean };

export function load_users(path: string): User[] {
	return JSON.parse(readFileSync(path, 'utf8'));
}

export function active_names(users: User[]): string[] {
	return users.filter((user) => user.active).map((user) => user.name);
}
