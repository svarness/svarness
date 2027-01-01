import { randomUUID } from 'node:crypto';
import {
	chmodSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as v from 'valibot';
import { settings_file } from './location.ts';

export type SettingsStore = {
	get_setting(key: string): string | undefined;
	set_setting(key: string, value: string | undefined): void;
};

const settings_schema = v.record(v.string(), v.string());

function read_settings_file(file: string): Map<string, string> {
	let text: string;

	try {
		text = readFileSync(file, 'utf8');
	} catch (error) {
		if (
			error instanceof Error &&
			'code' in error &&
			error.code === 'ENOENT'
		)
			return new Map();
		throw error;
	}

	try {
		const parsed = v.parse(settings_schema, JSON.parse(text));

		return new Map(Object.entries(parsed));
	} catch {
		throw new Error(
			`${file} is not a JSON object of string settings. Fix it or delete it.`,
		);
	}
}

function write_settings_file(
	file: string,
	values: Map<string, string>,
) {
	const sorted = Object.fromEntries(
		[...values.entries()].sort(([a], [b]) => a.localeCompare(b)),
	);

	const json = `${JSON.stringify(sorted, null, '\t')}\n`;
	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;

	try {
		writeFileSync(tmp, json, { mode: 0o600 });
		chmodSync(tmp, 0o600);
		renameSync(tmp, file);
	} catch (error) {
		rmSync(tmp, { force: true });
		throw error;
	}
}

export function open_settings(
	path: string = settings_file(),
): SettingsStore {
	if (path === ':memory:') {
		const values = new Map<string, string>();

		return {
			get_setting: (key) => values.get(key),
			set_setting(key, value) {
				if (value === undefined) values.delete(key);
				else values.set(key, value);
			},
		};
	}

	const file = resolve(path);
	const values = read_settings_file(file);

	return {
		get_setting: (key) => values.get(key),
		set_setting(key, value) {
			if (value === undefined) values.delete(key);
			else values.set(key, value);
			write_settings_file(file, values);
		},
	};
}
