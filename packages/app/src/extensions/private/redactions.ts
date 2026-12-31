import type {
	ExtensionJson,
	PrivateRedactions,
} from '@svarness/domain/harness-api';
import { invalid_path_chars } from '@svarness/local';
import {
	AuthFileError,
	read_private_text,
	update_private_file,
} from '@svarness/model/auth-file';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as v from 'valibot';
import { secrets_exist } from './file-check.ts';
import legacy_fields from './legacy-redactions.json' with { type: 'json' };

const sidecar = '.extension-redactions.json';
const field_path = v.array(v.string());
const field_paths = v.array(field_path);
const registry_json = v.pipe(v.string(), v.parseJson());

// Files predating the sidecar still need masking with no extension installed.
// A declaration can add fields but never replace these saved formats.
const legacy = new Map<string, PrivateRedactions>(
	Object.entries(legacy_fields),
);

function valid_redaction_file(name: string) {
	return (
		name !== '' &&
		name !== '.' &&
		name !== '..' &&
		name.toLowerCase() !== sidecar &&
		basename(name) === name &&
		!invalid_path_chars(name)
	);
}

function redaction_declarations(text: string) {
	const files: unknown = v.safeParse(registry_json, text).output;

	if (Array.isArray(files) || !v.is(v.object({}), files))
		throw new AuthFileError('Invalid private file redactions.');

	return new Map<string, unknown>(Object.entries(files));
}

export function declare_private_redactions(
	config_dir: string,
	path: string,
	redact: PrivateRedactions,
) {
	const name = basename(path);
	const registry = join(config_dir, sidecar);

	if (
		dirname(resolve(path)) !== resolve(config_dir) ||
		!valid_redaction_file(name)
	)
		throw new AuthFileError(
			'Expected a private file in the configuration directory.',
		);
	const parsed = v.safeParse(field_paths, redact);

	if (!parsed.success)
		throw new AuthFileError('Invalid private file redactions.');
	secrets_exist(path);
	secrets_exist(registry);
	update_private_file(registry, (text) => {
		const files = redaction_declarations(text);
		const current = files.has(name) ? files.get(name) : [];

		if (!v.is(field_paths, current))
			throw new AuthFileError('Invalid private file redactions.');
		const paths = new Map(current.map((p) => [JSON.stringify(p), p]));
		const count = paths.size;

		for (const p of parsed.output) paths.set(JSON.stringify(p), p);

		if (paths.size === count) return text;
		files.set(name, [...paths.values()]);

		return (
			JSON.stringify(Object.fromEntries(files), null, '\t') + '\n'
		);
	});
}

function redaction_sources(dir: string) {
	const files = new Map(legacy);
	const registry = join(dir, sidecar);

	try {
		if (!secrets_exist(registry)) return files;

		for (const [name, paths] of redaction_declarations(
			read_private_text(registry),
		)) {
			if (!valid_redaction_file(name) || !Array.isArray(paths))
				continue;

			const valid = paths.filter((path) => v.is(field_path, path));

			try {
				if (!valid.length || !secrets_exist(join(dir, name)))
					continue;
				files.set(name, [...(legacy.get(name) ?? []), ...valid]);
			} catch {
				// One unsafe file cannot suppress the others.
			}
		}
	} catch {
		// Missing or damaged metadata cannot disable legacy masking.
	}

	return files;
}

function values_at(data: ExtensionJson, path: readonly string[]) {
	let nodes = [data];

	for (const key of path) {
		nodes = nodes.flatMap((node) => {
			if (!v.is(v.object({}), node)) return [];

			return Object.entries(node).flatMap(([name, value]) =>
				key === '*' || name === key ? [value] : [],
			);
		});
	}

	return nodes.filter((node) => typeof node === 'string');
}

export function stored_private_redactions(auth_path: string) {
	const dir = dirname(auth_path);
	const values = new Set<string>();

	for (const [name, paths] of redaction_sources(dir)) {
		try {
			const path = join(dir, name);

			const text = legacy.has(name)
				? readFileSync(path, 'utf8')
				: read_private_text(path);

			const data: ExtensionJson = JSON.parse(text);

			for (const fields of paths)
				for (const value of values_at(data, fields))
					values.add(value);
		} catch {
			// Do not log parse errors: they can contain credentials.
		}
	}

	return [...values];
}
