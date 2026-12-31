import { state_dir } from '@svarness/store';
import * as ui from '@svarness/ui';
import * as blocks from '@svarness/ui/blocks';
import { component_source } from '@svarness/views';
import {
	link_view,
	view_modules,
	type ViewModules,
} from '@svarness/views/link';
import * as runtime from '@svarness/views/runtime';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile_component } from 'opentui-svelte/compile';
import renderer from 'opentui-svelte/renderer';
import type { Component } from 'svelte';
import { VERSION } from 'svelte/compiler';
import * as svelte_client from 'svelte/internal/client';
import 'svelte/internal/disclose-version';
import 'svelte/internal/flags/custom-renderer';

export type ViewComponent = Component<{ data: unknown }>;

const modules: ViewModules = {
	'opentui-svelte/renderer': { default: renderer },
	'svelte/internal/client': svelte_client,
	'svelte/internal/disclose-version': {},
	'svelte/internal/flags/custom-renderer': {},
	'@svarness/ui': ui,
	'@svarness/ui/blocks': blocks,
	'@svarness/views/runtime': runtime,
};

(globalThis as Record<symbol, unknown>)[view_modules] = modules;

export const view_cache = () => join(state_dir(), 'views');
const renderer_module = 'opentui-svelte/renderer';

const loaded = new Map<string, Promise<ViewComponent>>();

export function load_view(template: string): Promise<ViewComponent> {
	let source: string;

	try {
		source = component_source(template);
	} catch (error) {
		return Promise.reject(error);
	}

	const hash = createHash('sha256')
		.update(`${VERSION}\0${renderer_module}\0${source}`)
		.digest('hex')
		.slice(0, 32);

	let found = loaded.get(hash);

	if (!found) {
		found = compile_and_import(hash, source);
		loaded.set(hash, found);
		found.catch(() => loaded.delete(hash));
	}

	return found;
}

async function compile_and_import(
	hash: string,
	source: string,
): Promise<ViewComponent> {
	const dir = view_cache();
	const file = join(dir, `${hash}.js`);

	const code = link_view(
		compile_component(source, `view-${hash}.svelte`, {
			renderer: renderer_module,
			dev: false,
		}),
		Object.keys(modules),
	);

	await mkdir(dir, { recursive: true, mode: 0o700 });
	const current = await readFile(file, 'utf8').catch(() => undefined);

	if (current !== code) {
		const temporary = `${file}.${process.pid}.tmp`;
		await writeFile(temporary, code);
		await rename(temporary, file);
	}

	const module = (await import(pathToFileURL(file).href)) as {
		default: ViewComponent;
	};

	return module.default;
}
