import { error_text } from '@svarness/core';
import type { HookedCall, ToolHooks } from '@svarness/domain';
import { expand_home } from '@svarness/domain';
import type { ExtensionsInfo } from '@svarness/model';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import * as v from 'valibot';
import { ExtensionSettings } from '../settings/extension/settings.svelte.ts';
import { extension_secrets } from './credentials.ts';
import {
	extension_files,
	file_label,
	project_folders,
	user_folders,
	type ExtensionFile,
} from './files.ts';
import { module_url } from './module-url.ts';
import {
	installed_entries,
	package_records,
} from './package/store.ts';
import { UserExtensions } from './registry.ts';
import type { ToolHookContext } from './tool-hooks.ts';
import type { LiveContext } from './types.ts';

type FileScope = ExtensionsInfo['folders'][number]['scope'] | '-e';

const edit_tools = ['edit_file', 'write_file'];

function short_path(file: string) {
	const home = homedir();

	return file === home || file.startsWith(home + sep)
		? '~' + file.slice(home.length)
		: file;
}

const extension_module = v.object({
	default: v.function('It has no default export that is a function.'),
});

async function try_load(
	into: UserExtensions,
	file: string,
): Promise<string | undefined> {
	try {
		const loaded = v.parse(
			extension_module,
			await import(module_url(file)),
		);

		await into.register(async (api) => {
			await loaded.default(api);
		}, file);

		return undefined;
	} catch (error) {
		return error_text(error);
	}
}

async function load_extensions(
	into: UserExtensions,
	files: readonly string[],
) {
	for (const file of files) {
		if (into.loaded.includes(file)) continue;

		if (into.signal.aborted) break;
		const error = await try_load(into, file);

		if (into.signal.aborted) break;

		if (error === undefined) into.loaded.push(file);
		else into.failed.push({ file, error });
	}
}

export class ExtensionLoader {
	readonly found: UserExtensions;
	readonly settings: ExtensionSettings;
	ready: Promise<void> = Promise.resolve();
	readonly #runtime: {
		cwd: string;
		config_dir: string;
		runtime_url: string;
	};
	readonly #auth_path: string;
	readonly #trust: LiveContext['trust'];
	readonly #named: string[];
	readonly #personal: ReturnType<typeof user_folders>;
	readonly #project: ReturnType<typeof project_folders>;
	readonly #names = new Map<string, string>();

	constructor(live: LiveContext, runtime_url: string) {
		this.#runtime = {
			cwd: live.cwd,
			config_dir: dirname(live.auth_path),
			runtime_url,
		};
		this.#auth_path = live.auth_path;
		this.#trust = live.trust;
		this.settings = live.extensions ?? new ExtensionSettings();
		this.#personal = user_folders(live.auth_path);
		this.#project = project_folders(live.cwd);
		this.#named = (live.extension_files ?? []).map((file) =>
			resolve(live.cwd, file),
		);
		this.found = new UserExtensions({
			...this.#runtime,
			extensions: this.settings,
			trust: live.trust,
			interactive: live.interactive,
		});
		this.found.secrets = (source, signal) =>
			this.secrets(source, signal);
		this.found.add_themes = live.add_themes;
	}

	secrets(source: string, signal: AbortSignal) {
		return extension_secrets(
			this.#auth_path,
			this.found.identity(source),
			signal,
		);
	}

	hooks(context: ToolHookContext): ToolHooks {
		const hooks = this.found.hooks(() => this.ready, context);

		return {
			before: (call, signal) => hooks.before!(call, signal),
			after: async (call, result, signal) => {
				const text = await hooks.after?.(call, result, signal);
				const note = await this.#edit_note(call, result.is_error);

				return note ? `${text ?? result.text}\n\n${note}` : text;
			},
		};
	}

	async #load_error(file: string) {
		const scratch = new UserExtensions(this.#runtime);
		scratch.secrets = this.found.secrets;

		try {
			return await try_load(scratch, file);
		} finally {
			scratch.dispose();
		}
	}

	#entry(path: string) {
		const file = resolve(
			this.#runtime.cwd,
			expand_home(path, homedir()),
		);

		if (this.#named.includes(file))
			return { file, scope: '-e' as const };

		for (const { path: folder, scope } of this.#folders()) {
			const [top, ...rest] = relative(folder, file).split(sep);

			if (!top || top === '..' || rest.includes('..')) continue;

			const entries = extension_files(folder);

			const entry =
				entries.find((found) => found.file === file) ??
				entries.find((found) =>
					found.file.startsWith(join(folder, top) + sep),
				);

			if (entry) return { ...entry, scope };
		}

		return undefined;
	}

	async #edit_note(call: HookedCall, is_error: boolean) {
		if (
			is_error ||
			this.found.signal.aborted ||
			!edit_tools.includes(call.name)
		)
			return undefined;
		const { path } = call.input;

		const entry =
			typeof path === 'string' ? this.#entry(path) : undefined;

		if (!entry) return undefined;
		const { file, scope } = entry;

		if (
			!this.#active(entry, scope) ||
			this.settings.list.some(
				(row) => row.id === this.found.identity(file) && !row.enabled,
			)
		)
			return undefined;

		const error = await this.#load_error(file);

		this.found.notify(
			error === undefined
				? `Extension changed: ${file}. /reload applies it.`
				: `Extension changed: ${file}, and it does not load. /extensions shows why after /reload.`,
		);

		return error === undefined
			? `The extension ${file} still loads. It takes effect when the user runs /reload.`
			: `The extension ${file} does not load: ${error}\nFix it; until it loads, /reload leaves it out.`;
	}

	#folders(): ExtensionsInfo['folders'] {
		const folders: ExtensionsInfo['folders'] = [
			{ path: this.#personal.path, scope: 'user' },
		];

		if (this.#trust?.trusted() === true)
			folders.push({ path: this.#project.path, scope: 'project' });

		return folders;
	}

	info(): ExtensionsInfo {
		const { loaded, failed } = this.found;

		return {
			folders: this.#folders(),
			loaded: [...loaded],
			names: Object.fromEntries(this.#names),
			skill_dirs: this.found.skill_dirs,
			failed: [...failed],
		};
	}

	#active(entry: ExtensionFile, scope: FileScope) {
		return this.settings.add(
			entry.id ?? entry.file,
			`${file_label(entry)} (${scope})`,
			entry.display
				? (entry.description ?? '')
				: short_path(entry.file),
			entry.display,
		);
	}

	#load(
		files: readonly ExtensionFile[],
		scope: FileScope,
		records: string[] = [],
	) {
		const active: string[] = [];

		const add = (entry: ExtensionFile) => {
			const { file, id, label } = entry;

			if (id !== undefined) this.found.package_ids.set(file, id);

			if (!this.#active(entry, scope)) return;

			if (label !== undefined) this.#names.set(file, label);
			active.push(file);
		};

		files.forEach(add);

		for (const record of records) {
			try {
				installed_entries(record).forEach(add);
			} catch (error) {
				this.found.failed.push({
					file: record,
					error: String(error),
				});
			}
		}

		this.ready = this.ready.then(() =>
			load_extensions(this.found, active),
		);
	}

	#records(file: string) {
		try {
			return package_records(file);
		} catch (error) {
			this.found.failed.push({ file, error: String(error) });

			return [];
		}
	}

	load() {
		const trust = this.#trust;
		this.#load(
			extension_files(this.#personal.path),
			'user',
			this.#records(this.#personal.packages),
		);
		this.#load(
			this.#named.map((file) => ({ file })),
			'-e',
		);

		const project = this.#records(this.#project.packages);

		const trusted = () => {
			if (trust?.trusted() !== true) return;
			const files = extension_files(this.#project.path);
			this.#load(files, 'project', project);

			return files;
		};

		const initial = trusted();

		if (trust) {
			const stop = trust.listen(trusted);
			this.found.signal.addEventListener('abort', stop, {
				once: true,
			});

			if (
				project.length ||
				(initial ?? extension_files(this.#project.path)).length
			)
				trust.ask('This project adds extensions.');
		}
	}
}
