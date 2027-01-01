import {
	type ExtraTool,
	type WorkspaceListEntry,
	type WorkspaceTools,
	type WorkspaceWriter,
} from '@svarness/domain';
import { randomUUID } from 'node:crypto';
import {
	link,
	mkdir,
	open,
	opendir,
	realpath,
	rename,
	stat,
	unlink,
} from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import {
	run_codemode,
	run_view_script,
	type CodemodeEnvironment,
} from '../codemode.ts';
import {
	file_error,
	file_locator,
	inside,
	resolve_path,
	writable_bytes,
} from '../file/checks.ts';
import {
	file_text,
	list_entry_page,
	read_file,
	read_full_text,
	read_image,
} from '../file/read.ts';
import { mention_files } from '../mention-files.ts';
import { for_model, fs_error } from '../read-failure.ts';

async function list_directory(dir: string, signal: AbortSignal) {
	const entries: WorkspaceListEntry[] = [];

	signal.throwIfAborted();

	for await (const entry of await opendir(dir)) {
		signal.throwIfAborted();

		const folder = entry.isSymbolicLink()
			? await stat(join(dir, entry.name)).then(
					(info) => info.isDirectory(),
					() => false,
				)
			: entry.isDirectory();

		entries.push({ name: entry.name, directory: folder });
	}

	signal.throwIfAborted();

	return entries;
}

async function plain<T>(run: () => Promise<T>) {
	try {
		return await run();
	} catch (error) {
		throw fs_error(error);
	}
}

function local_readers(
	locate: (path: string) => string,
): Required<
	Pick<WorkspaceTools, 'read' | 'read_text' | 'read_image' | 'list'>
> &
	Required<Pick<WorkspaceTools, 'listing'>> {
	function read<T>(
		path: string,
		signal: AbortSignal,
		run: (file: string) => Promise<T>,
	) {
		return for_model('read', path, signal, () =>
			plain(() => run(locate(path))),
		);
	}

	// One scan serves the model's text and the entries a script reads.
	const listing: NonNullable<WorkspaceTools['listing']> = (
		path,
		signal,
		page,
	) =>
		for_model('list', path, signal, () =>
			plain(async () =>
				list_entry_page(
					await list_directory(locate(path), signal),
					page?.limit,
				),
			),
		);

	return {
		read: (path, signal, page) =>
			read(path, signal, (file) => read_file(file, signal, page)),
		read_text: (path, signal) =>
			read(path, signal, (file) => read_full_text(file, signal)),
		read_image: (path, signal, detect) =>
			read(path, signal, (file) => read_image(file, signal, detect)),
		listing,
		async list(path, signal, page) {
			return (await listing(path, signal, page)).text;
		},
	};
}

async function write_destination(named: string) {
	let head = dirname(named);
	const tail: string[] = [basename(named)];

	for (;;) {
		try {
			head = await realpath(head);
			break;
		} catch (error) {
			if (
				(error as NodeJS.ErrnoException).code !== 'ENOENT' ||
				head === '/'
			)
				throw fs_error(error);
			tail.unshift(basename(head));
			head = dirname(head);
		}
	}

	let file = join(head, ...tail);

	if (tail.length === 1)
		file = await realpath(file).catch(() => file);

	const folder = await stat(file).then(
		(info) => info.isDirectory(),
		() => false,
	);

	if (folder) throw new Error(file_error);

	return file;
}

export type WorkspaceToolsOptions = {
	home?: string;
};

export async function create_workspace_tools(
	cwd: string,
	options: WorkspaceToolsOptions = {},
) {
	const root = await realpath(cwd);

	if (!(await stat(root)).isDirectory())
		throw new Error('Expected a workspace directory.');

	const locate = (path: string) =>
		resolve_path(path, root, options.home);

	const files = local_readers(locate);
	const file_path = file_locator(root, locate);

	const writer: WorkspaceWriter = {
		async resolve(path, signal) {
			signal.throwIfAborted();
			const named = await file_path(path, signal);
			const file = await write_destination(named);

			return {
				path: inside(file, root) ? relative(root, file) : file,
			};
		},
		snapshot: (path, signal) =>
			plain(async () =>
				file_text(await file_path(path, signal), signal),
			),
		async write(path, before, after, signal) {
			const target = await file_path(path, signal);
			const bytes = writable_bytes(after);

			return plain(async () => {
				if ((await file_text(target, signal)) !== before)
					return 'stale' as const;

				const mode =
					before === null
						? undefined
						: (await stat(target)).mode & 0o777;

				if (before === null)
					await mkdir(dirname(target), { recursive: true });

				const staged = join(
					dirname(target),
					`.svarness-${randomUUID()}.tmp`,
				);

				const file = await open(staged, 'wx', 0o666);
				let published = false;

				try {
					try {
						await file.writeFile(bytes);

						if (mode !== undefined) await file.chmod(mode);
					} finally {
						await file.close();
					}

					signal.throwIfAborted();

					if (before === null) {
						try {
							await link(staged, target);
						} catch (error) {
							if ((error as NodeJS.ErrnoException).code === 'EEXIST')
								return 'stale' as const;
							throw error;
						}

						return 'applied' as const;
					}

					if ((await file_text(target, signal)) !== before)
						return 'stale' as const;
					await rename(staged, target);
					published = true;

					return 'applied' as const;
				} finally {
					if (!published) await unlink(staged);
				}
			});
		},
		async remove(path, expected, signal) {
			const target = await file_path(path, signal);

			return plain(async () => {
				signal.throwIfAborted();

				if ((await file_text(target, signal)) !== expected)
					return 'stale' as const;
				await unlink(target);

				return 'applied' as const;
			});
		},
	};

	// Sessions come and go after these tools exist, so the harness binds a
	// resolver instead of one environment. Views keep no store.
	let environment:
		| (() => CodemodeEnvironment | undefined)
		| undefined;

	return {
		...files,
		writer,
		list_files: (directory: string, signal: AbortSignal) =>
			mention_files(root, locate(directory), signal),
		codemode: (
			code: string,
			signal: AbortSignal,
			extra?: readonly ExtraTool[],
			trace?: Parameters<WorkspaceTools['codemode']>[3],
		) =>
			run_codemode(
				files,
				code,
				signal,
				extra,
				trace,
				environment?.(),
			),
		bind_codemode_environment(
			resolve: () => CodemodeEnvironment | undefined,
		) {
			environment = resolve;
		},
		view_script: (code: string, signal: AbortSignal) =>
			run_view_script(files, code, signal),
	};
}
