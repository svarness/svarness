import { existsSync, readdirSync } from 'node:fs';
import { basename, extname, relative, resolve } from 'node:path';

export type BoundaryIssue = {
	file: string;
	line: number;
	message: string;
};

export const test_file = /\.(test|spec)\.[jt]sx?$|\/src\/test\//;

export const eval_fixture =
	/^tools\/benchmarks\/cases\/.+\/fixture\//;

const ignored = new Set([
	'node_modules',
	'.git',
	'.svelte-kit',
	'build',
	'dist',
	'coverage',
	'test-results',
	'playwright-report',
]);

export function all_files(directory: string): string[] {
	if (!existsSync(directory)) return [];

	return readdirSync(directory, { withFileTypes: true }).flatMap(
		(entry) => {
			if (ignored.has(entry.name)) return [];
			const path = resolve(directory, entry.name);

			return entry.isDirectory() ? all_files(path) : [path];
		},
	);
}

export function source_files(directory: string): string[] {
	return all_files(directory).filter((path) =>
		['.ts', '.tsx', '.js', '.jsx', '.svelte'].includes(extname(path)),
	);
}

const host_roots = ['apps', 'packages', 'scripts', 'tools'];

export function extension_package(file: string) {
	const [group, folder, entry] = file.split('/');

	if (group === 'extensions' && folder && entry)
		return group + '/' + folder;
}

export function extension_directories(root: string) {
	const base = resolve(root, 'extensions');

	if (!existsSync(base)) return [];

	return readdirSync(base, { withFileTypes: true })
		.filter(
			(entry) => entry.isDirectory() && entry.name !== 'node_modules',
		)
		.map((entry) => 'extensions/' + entry.name);
}

export function boundary_path(file: string) {
	if (eval_fixture.test(file)) return false;

	const [group] = file.split('/');

	if (
		file.includes('/') &&
		!host_roots.includes(group) &&
		!extension_package(file)
	)
		return false;

	return (
		/\.(?:[cm]?[jt]sx?|svelte)$/.test(file) ||
		/^(?:package|tsconfig(?:\..+)?)\.json$/.test(basename(file))
	);
}

export function boundary_files(root: string) {
	const files = readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => entry.name);

	for (const group of [...host_roots, ...extension_directories(root)])
		for (const path of all_files(resolve(root, group)))
			files.push(relative(root, path));

	return files.filter(boundary_path);
}
