import { Settings } from '@svarness/app/settings/settings.svelte';
import { open_test_session } from '@svarness/app/test/session';
import { Conversation } from '@svarness/core';
import type { ChatModel } from '@svarness/domain';
import { temp_folder } from '@svarness/domain/testing';
import { create_workspace_tools } from '@svarness/local';
import * as live from '@svarness/model';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { onTestFinished } from 'vite-plus/test';
import {
	extension_ports,
	type ExtensionRuntime,
} from '../extensions/index.ts';
import {
	bind_live_services,
	open_live_model,
} from '../live-model.ts';
import { render_app } from './app.ts';
import { test_models } from './settings.ts';

export function extension_workspace() {
	const dir = temp_folder('svarness-extension-');

	return { cwd: dir, auth_path: join(dir, 'auth.json') };
}

export function user_extension_workspace() {
	const { cwd: home } = extension_workspace();
	const { cwd } = extension_workspace();

	return {
		home,
		cwd,
		auth_path: join(home, 'svarness', 'auth.json'),
	};
}

export function write_fixture(path: string, text: string) {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
}

export async function live_extension_session(
	model: ChatModel = { async reply() {} },
) {
	const { cwd } = extension_workspace();

	const opened = open_live_model(
		live,
		cwd,
		await create_workspace_tools(cwd),
		new Settings(),
		await test_models(),
		{ approve: false, extensions: [] },
	);

	const slot = opened.extensions.user;
	const { chat, stores, session, close } = open_test_session(model);
	onTestFinished(() => {
		slot.found.dispose();
		close();
	});
	opened.bind(
		chat,
		{ model, ...extension_ports(opened.extensions) },
		{
			stores,
			workspace: session.services.workspace,
			session: () => session.services.current_session(),
		},
	);
	bind_live_services(session, opened);
	await slot.ready;

	return {
		slot,
		chat,
		stores,
		services: session.services,
		extensions: opened.extensions,
	};
}

export function documented_extension(cwd: string, file: string) {
	const page = readFileSync(
		join(
			import.meta.dirname,
			'../../../../docs/extension-examples.md',
		),
		'utf8',
	);

	const blocks = page.matchAll(
		/^```ts\n\/\/ ([\w-]+\.ts)\n([\s\S]*?)^```$/gm,
	);

	const snippet = blocks.find((match) => match[1] === file);

	if (!snippet) throw new Error(`Missing extension example: ${file}`);
	const path = join(cwd, file);
	writeFileSync(path, snippet[2]);

	return path;
}

export async function render_extension(
	extensions: ExtensionRuntime,
	width: number,
) {
	const conversation = new Conversation({
		model: { async reply() {} },
	});

	const ui = await render_app(conversation, { width, extensions });

	return {
		keys: ui.mockInput,
		mouse: ui.mockMouse,
		frame: (text: string) => ui.waitForFrame((s) => s.includes(text)),
		gone: (text: string) => ui.waitForFrame((s) => !s.includes(text)),
	};
}
