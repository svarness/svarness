import { existsSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
	folder_package,
	package_folder,
	personal_home,
	project_home,
} from './package/store.ts';

function folders(home: string) {
	return {
		path: join(home, 'extensions'),
		packages: package_folder(home),
	};
}

export const user_folders = (auth_path: string) =>
	folders(personal_home(auth_path));

export const project_folders = (cwd: string) =>
	folders(project_home(cwd));

const script = /\.(ts|mts|js|mjs)$/;
const indexes = ['index.ts', 'index.js'];

export type ExtensionFile = {
	file: string;
	label?: string;
	display?: string;
	description?: string;
	id?: string;
};

export function file_label({ file, label }: ExtensionFile) {
	if (label !== undefined) return label;
	const name = basename(file);

	return indexes.includes(name) ? basename(dirname(file)) : name;
}

export function extension_files(folder: string): ExtensionFile[] {
	if (!existsSync(folder)) return [];

	return readdirSync(folder, { withFileTypes: true })
		.sort((a, b) => a.name.localeCompare(b.name))
		.flatMap((entry) => {
			const path = join(folder, entry.name);

			if (entry.isFile())
				return script.test(entry.name) ? [{ file: path }] : [];

			const pkg = folder_package(path);

			if (pkg)
				return pkg.extensions.map((entry) => ({
					file: join(path, entry),
					label: pkg.name,
					display:
						pkg.extensions.length > 1
							? `${pkg.display} • ${entry}`
							: pkg.display,
					description: pkg.description,
				}));

			const index = indexes.find((name) =>
				existsSync(join(path, name)),
			);

			return index ? [{ file: join(path, index) }] : [];
		});
}
