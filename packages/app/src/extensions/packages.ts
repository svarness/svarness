import { error_text } from '@svarness/core';
import { default_auth_path } from '@svarness/model';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	realpathSync,
	renameSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import type { PackageLaunch } from '../args.ts';
import {
	extension_files,
	project_folders,
	user_folders,
} from './files.ts';
import { fetch_extension } from './npm.ts';
import {
	package_entries,
	package_folder,
	package_key,
	package_records,
	personal_home,
	project_home,
	read_installation,
	type InstalledExtension,
} from './package/store.ts';

function storage(launch: PackageLaunch) {
	const home = launch.project
		? project_home(realpathSync(launch.cwd))
		: personal_home(default_auth_path());

	const folder = package_folder(home);

	for (const path of [home, folder]) {
		const info = lstatSync(path, { throwIfNoEntry: false });

		if (info && !info.isDirectory())
			throw new Error(`Expected a directory: ${path}`);
	}

	return folder;
}

function package_label({
	name,
	version,
	pinned,
	automatic,
}: InstalledExtension) {
	return `npm:${name}@${version}${pinned ? ' (pinned)' : ''}${automatic ? ' (companion)' : ''}`;
}

type Install = {
	name: string;
	version?: string;
	automatic?: boolean;
};

async function install(
	folder: string,
	{ name, version: pin, automatic }: Install,
	previous: InstalledExtension | undefined,
	fetch: typeof fetch_extension,
) {
	const key = package_key(name);
	const file = join(folder, key + '.json');

	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const tree = mkdtempSync(join(folder, `${key}-`));
	let saved: InstalledExtension;
	let companions: ReturnType<typeof package_entries>['companions'];

	try {
		await fetch(tree, name, pin);
		const pkg = package_entries(tree, name, pin);
		companions = pkg.companions;
		saved = {
			name,
			version: pkg.version,
			automatic,
			companions: companions?.map((item) => item.name),
			pinned: !!pin,
			directory: basename(tree),
		};
		const staged = join(tree, 'active.json');
		writeFileSync(staged, `${JSON.stringify(saved, null, 2)}\n`, {
			flag: 'wx',
			mode: 0o600,
		});
		renameSync(staged, file);
	} catch (error) {
		rmSync(tree, { recursive: true, force: true });
		throw error;
	}

	if (previous)
		rmSync(join(folder, previous.directory), {
			recursive: true,
			force: true,
		});

	return { saved, companions };
}

export async function run_package_command(
	launch: PackageLaunch,
	fetch = fetch_extension,
) {
	const { action, name, version, project } = launch;
	const folder = storage(launch);
	const scope = project ? 'project' : 'personal';

	const lines: string[] = [];

	const installed = new Map(
		package_records(folder)
			.map(read_installation)
			.map((pkg) => [pkg.name, pkg]),
	);

	const visited = new Set<string>();

	function available(key: string) {
		const personal = user_folders(default_auth_path());

		const linked = (path: string) =>
			extension_files(path).some((entry) => entry.label === key);

		return (
			linked(personal.path) ||
			(project &&
				(existsSync(
					join(personal.packages, package_key(key) + '.json'),
				) ||
					linked(project_folders(launch.cwd).path)))
		);
	}

	async function add(request: Install) {
		if (visited.has(request.name)) return;
		visited.add(request.name);

		const { saved, companions } = await install(
			folder,
			request,
			installed.get(request.name),
			fetch,
		);

		installed.set(saved.name, saved);
		lines.push(`Installed ${package_label(saved)}`);

		for (const item of companions ?? []) {
			const current = installed.get(item.name);

			if (
				current &&
				(!current.automatic || current.pinned || action !== 'update')
			)
				continue;

			try {
				if (!current && available(item.name)) continue;
				await add({ ...item, automatic: true });
			} catch (error) {
				lines.push(
					`Companion npm:${item.name} unavailable: ${error_text(error)}`,
				);
			}
		}
	}

	function remove(pkg: InstalledExtension) {
		unlinkSync(join(folder, package_key(pkg.name) + '.json'));
		rmSync(join(folder, pkg.directory), {
			recursive: true,
			force: true,
		});
		installed.delete(pkg.name);
		lines.push(`Removed ${package_label(pkg)}`);
	}

	if (action === 'install' && name) await add({ name, version });
	else {
		if (name && !installed.has(name))
			throw new Error(`No ${scope} installation of npm:${name}.`);

		for (const pkg of installed.values()) {
			if (name && name !== pkg.name) continue;

			if (action === 'remove') remove(pkg);
			else if (action === 'list') lines.push(package_label(pkg));
			else if (pkg.pinned)
				lines.push(`Skipped ${package_label(pkg)}`);
			else await add({ name: pkg.name, automatic: pkg.automatic });
		}
	}

	// Only explicitly installed packages own their companion trees.
	if (action !== 'list') {
		const keep = new Set<string>();

		for (const pkg of installed.values())
			if (!pkg.automatic) keep.add(pkg.name);

		for (const owner of keep)
			for (const child of installed.get(owner)?.companions ?? [])
				keep.add(child);

		for (const pkg of installed.values())
			if (!keep.has(pkg.name)) remove(pkg);
	}

	return (
		lines.join('\n') || `No ${scope} extension packages installed.`
	);
}
