import { has_code } from '@svarness/core';
import {
	image_header_bytes,
	is_home_path,
	type WorkspaceTools,
} from '@svarness/domain';
import type {
	WorkspaceAdapter,
	WorkspaceOperations,
} from '@svarness/domain/harness-api';
import {
	file_error,
	file_locator,
	for_model,
	image_from_bytes,
	inside,
	list_entry_page,
	max_command_output,
	read_page,
	resolve_path,
	run_codemode,
	run_view_script,
	utf8_text,
	writable_bytes,
} from '@svarness/local';
import { relative } from 'node:path';

export function workspace(
	adapter: WorkspaceAdapter,
): WorkspaceOperations {
	const { root } = adapter.place;

	const locate = async (path: string, signal: AbortSignal) =>
		resolve_path(
			path,
			root,
			is_home_path(path) ? await adapter.home(signal) : root,
		);

	const destination = file_locator(root, locate);

	function read<T>(
		path: string,
		signal: AbortSignal,
		run: (file: string) => Promise<T>,
	) {
		return for_model('read', path, signal, async () =>
			run(await locate(path, signal)),
		);
	}

	const listing: NonNullable<WorkspaceTools['listing']> = (
		path,
		signal,
		options,
	) =>
		for_model('list', path, signal, async () => {
			const names = await adapter.list(
				await locate(path, signal),
				signal,
			);

			return list_entry_page(
				names.map((name) =>
					name.endsWith('/')
						? { name: name.slice(0, -1), directory: true }
						: { name, directory: false },
				),
				options?.limit,
			);
		});

	const files: Required<
		Pick<WorkspaceTools, 'read' | 'read_text' | 'read_image' | 'list'>
	> = {
		read: (path, signal, options) =>
			read(path, signal, async (file) =>
				read_page(
					[await adapter.read(file, signal)],
					signal,
					options,
				),
			),
		read_text: (path, signal) =>
			read(path, signal, async (file) =>
				utf8_text(await adapter.read(file, signal)),
			),
		read_image: (path, signal, detect) =>
			read(path, signal, async (file) => {
				if (
					adapter.header &&
					!detect(
						await adapter.header(file, image_header_bytes, signal),
					)
				)
					return;

				return image_from_bytes(
					await adapter.read(file, signal),
					detect,
				);
			}),
		list: async (path, signal, options) =>
			(await listing(path, signal, options)).text,
	};

	return {
		place: adapter.place,
		tools: {
			...files,
			listing,
			codemode: run_codemode.bind(undefined, files),
		},
		views: {
			run: (code, signal) => run_view_script(files, code, signal),
		},
		writer: {
			async resolve(path, signal) {
				const file = await adapter.resolve(
					await destination(path, signal),
					signal,
				);

				if (file === undefined) throw new Error(file_error);

				return {
					path: inside(file, root) ? relative(root, file) : file,
				};
			},
			async snapshot(path, signal) {
				try {
					return utf8_text(
						await adapter.read(
							await destination(path, signal),
							signal,
						),
					);
				} catch (error) {
					if (has_code(error, 'ENOENT')) return null;
					throw error;
				}
			},
			write: async (path, before, after, signal) =>
				adapter.write(
					await destination(path, signal),
					before,
					writable_bytes(after),
					signal,
				),
			remove: async (path, expected, signal) =>
				adapter.remove(
					await destination(path, signal),
					expected,
					signal,
				),
		},
		shell: {
			cwd: root,
			async run(command, options) {
				const result = await adapter.run(command, options);

				const omitted = Math.max(
					0,
					result.output.length - max_command_output,
				);

				return {
					...result,
					output: result.output.slice(omitted),
					omitted,
				};
			},
		},
	};
}
