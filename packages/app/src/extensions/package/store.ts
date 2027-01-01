import { extension_display_name } from '@svarness/domain';
import {
	existsSync,
	lstatSync,
	readFileSync,
	readdirSync,
	realpathSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import * as v from 'valibot';
import { package_spec } from './spec.ts';

export const personal_home = (auth_path: string) =>
	dirname(resolve(auth_path));

export const project_home = (cwd: string) =>
	resolve(cwd, '.svarness');

export const package_folder = (home: string) =>
	join(home, 'extension-packages');

export const package_key = (name: string) =>
	`npm-${name.replace('/', '+')}`;

const installation_record = v.pipe(
	v.string(),
	v.parseJson(),
	v.strictObject({
		name: v.string(),
		version: v.string(),
		pinned: v.boolean(),
		automatic: v.optional(v.boolean()),
		companions: v.optional(v.array(v.string())),
		directory: v.string(),
	}),
);

export type InstalledExtension = v.InferOutput<
	typeof installation_record
>;

function package_text(file: string) {
	if (!lstatSync(file).isFile())
		throw new Error(`Expected a regular file: ${file}`);

	return readFileSync(file, 'utf8');
}

export function package_records(folder: string) {
	if (!existsSync(folder)) return [];

	return readdirSync(folder)
		.filter(
			(name) => name.startsWith('npm-') && name.endsWith('.json'),
		)
		.sort()
		.map((name) => join(folder, name));
}

export function read_installation(file: string): InstalledExtension {
	const saved = v.parse(installation_record, package_text(file));
	const { name, version, directory } = saved;
	const checked = package_spec(`npm:${name}@${version}`);
	const key = package_key(name);

	if (
		checked.name !== name ||
		checked.version !== version ||
		basename(file) !== `${key}.json` ||
		!directory.startsWith(`${key}-`) ||
		!/^[a-zA-Z0-9]{6}$/.test(directory.slice(key.length + 1))
	)
		throw new Error(`Invalid installed extension record: ${file}`);

	return saved;
}

const extension_manifest = v.pipe(
	v.string(),
	v.parseJson(),
	v.object({
		name: v.string(),
		version: v.string(),
		description: v.fallback(v.optional(v.string()), undefined),
		svarness: v.object({
			displayName: v.fallback(v.optional(v.string()), undefined),
			extensions: v.pipe(v.array(v.string()), v.minLength(1)),
			companions: v.optional(v.array(v.string())),
		}),
	}),
);

function package_description(text?: string) {
	const clean = text?.trim();

	return clean || undefined;
}

export function folder_package(root: string) {
	const file = join(root, 'package.json');

	if (!existsSync(file)) return;

	const parsed = v.safeParse(extension_manifest, package_text(file));

	if (!parsed.success) return;
	const { name, description, svarness } = parsed.output;

	return {
		name,
		display: extension_display_name(name, svarness.displayName),
		description: package_description(description),
		extensions: svarness.extensions,
	};
}

export function package_entries(
	folder: string,
	name: string,
	expected?: string,
) {
	const root = join(folder, 'node_modules', name);
	const base = join(realpathSync(folder), 'node_modules', name);

	if (realpathSync(root) !== base)
		throw new Error(`Unexpected package link: ${root}`);

	const parsed = v.safeParse(
		extension_manifest,
		package_text(join(root, 'package.json')),
	);

	if (!parsed.success)
		throw new Error(
			`${name} needs a non-empty svarness.extensions array in package.json.`,
		);
	const { version, description, svarness } = parsed.output;

	if (
		parsed.output.name !== name ||
		package_spec(`npm:${name}@${version}`).version !== version ||
		(expected && version !== expected)
	)
		throw new Error(
			`Unexpected package name or version for ${name}.`,
		);

	const entries = svarness.extensions.map((entry) => {
		const path = entry.replace(/^\.\//, '');

		if (
			!/\.[cm]?js$/.test(path) ||
			/[\\:\p{Cc}]/u.test(path) ||
			path
				.split('/')
				.some(
					(part) =>
						!part ||
						part === '..' ||
						part === '.' ||
						part === 'node_modules',
				)
		)
			throw new Error(`Invalid extension entry in ${name}: ${entry}`);
		const file = join(root, path);

		if (
			!lstatSync(file).isFile() ||
			realpathSync(file) !== join(base, path)
		)
			throw new Error(`Expected a regular extension file: ${file}`);

		return { file, path };
	});

	if (
		new Set(entries.map((entry) => entry.file)).size !==
		entries.length
	)
		throw new Error(`Duplicate extension entry in ${name}.`);

	return {
		version,
		entries,
		companions: svarness.companions?.map(package_spec),
		display: extension_display_name(name, svarness.displayName),
		description: package_description(description),
	};
}

export function installed_entries(file: string) {
	const { name, version, directory } = read_installation(file);
	const tree = join(dirname(file), directory);

	if (!lstatSync(tree).isDirectory())
		throw new Error(`Expected an extension directory: ${tree}`);
	const { entries, display, description } = package_entries(
		tree,
		name,
		version,
	);

	return entries.map((entry) => ({
		file: entry.file,
		display:
			entries.length > 1 ? `${display} • ${entry.path}` : display,
		description,
		id: join(dirname(file), package_key(name), entry.path),
		label:
			`npm:${name}@${version}` +
			(entries.length > 1 ? ` • ${entry.path}` : ''),
	}));
}
