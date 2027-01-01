import {
	extension_files,
	project_folders,
	user_folders,
} from '@svarness/app/extensions/files';
import { blocked_reason } from '@svarness/app/extensions/tool-hooks';
import { Questions } from '@svarness/app/questions';
import { ExtensionSettings } from '@svarness/app/settings/extension/settings.svelte';
import { ProjectTrust } from '@svarness/app/trust';
import type { HookedCall } from '@svarness/domain';
import { create_workspace_tools } from '@svarness/local';
import {
	built_in_tool_names,
	open_trust_store,
	run_call,
} from '@svarness/model';
import { notice_text } from '@svarness/presentation';
import { open_settings } from '@svarness/store';
import { existsSync, readFileSync, utimesSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { flushSync } from 'svelte';
import { toStore } from 'svelte/store';
import { beforeEach, expect, test } from 'vite-plus/test';
import {
	documented_extension,
	user_extension_workspace,
	write_fixture as write,
} from '../../test/extensions.ts';
import { load_user_extensions } from './index.ts';

let cwd: string;
let auth_path: string;

beforeEach(() => {
	({ cwd, auth_path } = user_extension_workspace());
});

const guard = `
export default function (svarness) {
	svarness.on('tool_call', async (call, ctx) => {
		if (call.name === 'read' && call.input.path === '.env')
			return { block: true, reason: 'No reading .env.' };

		if (call.name === 'run_command' && String(call.input.command).startsWith('rm '))
			if (!(await ctx.ui.confirm('Run it?', call.input.command)))
				return { block: true };
	});
	svarness.on('tool_result', (result) => ({
		text: result.text.replaceAll('hunter2', '[hidden]'),
	}));
	svarness.register_tool({
		name: 'greet',
		description: 'Greets.',
		parameters: { type: 'object', properties: {} },
		run: async () => ({ text: 'hello' }),
	});
}
`;

const signal = () => new AbortController().signal;

test('a missing tool descriptor reports how to upgrade without partial registration', async () => {
	write(
		join(user_folders(auth_path).path, 'old.mjs'),
		`export default api => {
			api.register_command({name:'old', description:'Old', run(){}});
			api.register_tool(api.removed_tool);
		}`,
	);
	const slot = load_user_extensions({ auth_path, cwd });
	await slot.ready;
	expect(slot.found.failed[0]?.error).toContain(
		'Update the extension and run /reload',
	);
	expect(slot.found.command('old')).toBeUndefined();
	slot.found.dispose();
});

test('a file in the user folder loads, and its handlers block, ask and rewrite', async () => {
	const questions = new Questions();

	const guard_file = join(user_folders(auth_path).path, 'guard.ts');

	write(guard_file, guard);

	const slot = load_user_extensions({
		auth_path,
		cwd,
		questions,
	});

	const before = (name: string, input: HookedCall['input']) =>
		slot.hooks.before!({ name, input }, signal());

	expect(await before('read', { path: '.env' })).toBe(
		blocked_reason('No reading .env.', guard_file),
	);
	expect(await before('read', { path: 'a.md' })).toBeUndefined();
	expect(slot.found.tools.map((tool) => tool.name)).toEqual([
		'greet',
	]);

	expect(
		await slot.hooks.after!(
			{ name: 'read', input: {} },
			{ text: 'pw hunter2', is_error: false },
			signal(),
		),
	).toBe('pw [hidden]');

	for (const [picked, blocked] of [
		['No', blocked_reason('Blocked by an extension.', guard_file)],
		['Yes', undefined],
	] as const) {
		const stop = questions.listen(() => {
			const ask = questions.pending;

			if (ask)
				questions.answer(ask.id, {
					kind: 'answered',
					picked: [picked],
				});
		});

		expect(
			await before('run_command', { command: 'rm -rf build' }),
		).toBe(blocked);
		stop();
	}
});

test('a folder package uses its declared entry for loading and its switch', async () => {
	const root = join(user_folders(auth_path).path, 'hello');
	const file = join(root, 'dist', 'main.mjs');
	write(
		join(root, 'package.json'),
		JSON.stringify({
			name: 'hello',
			version: '1.0.0',
			description: 'Greet the user.',
			svarness: {
				displayName: 'Hello World',
				extensions: ['./dist/main.mjs'],
			},
		}),
	);
	write(join(root, 'index.js'), 'throw new Error("wrong entry");');
	write(file, guard);
	const store = open_settings(':memory:');
	store.set_setting(`extension:${file}`, 'off');
	const extensions = new ExtensionSettings(store);

	const open = (extensions: ExtensionSettings) =>
		load_user_extensions({ auth_path, cwd, extensions });

	const disabled = open(extensions);
	await disabled.ready;
	expect(disabled.info().loaded).toEqual([]);
	expect(extensions.rows[0]).toMatchObject({
		label: 'Hello World',
		hint: 'Greet the user. • hello (user)',
	});
	expect(notice_text(disabled.describe())).toContain(
		'hello (user): Off',
	);
	extensions.toggle(file);
	disabled.found.dispose();
	const slot = open(new ExtensionSettings(store));
	await slot.ready;
	expect(slot.info().loaded).toEqual([file]);
	expect(slot.info().names?.[file]).toBe('hello');
	expect(slot.found.tools.map((tool) => tool.name)).toEqual([
		'greet',
	]);
	slot.found.dispose();
});

test('a file that fails is named with the reason, and the others still load', async () => {
	const folder = user_folders(auth_path).path;

	write(join(folder, 'a-broken.ts'), 'export default 1;');
	write(
		join(folder, 'b-throws.js'),
		'export default () => { throw new Error("boom"); };',
	);
	write(
		join(folder, 'c-good', 'index.ts'),
		'export default () => {};',
	);
	write(join(folder, 'notes.md'), 'not an extension');

	const slot = load_user_extensions({ auth_path, cwd });

	await slot.ready;
	expect(slot.found.loaded).toEqual([
		join(folder, 'c-good', 'index.ts'),
	]);
	expect(slot.found.failed).toEqual([
		{
			file: join(folder, 'a-broken.ts'),
			error: 'It has no default export that is a function.',
		},
		{ file: join(folder, 'b-throws.js'), error: 'boom' },
	]);
	expect(notice_text(slot.describe())).toContain('boom');
});

test('only successful files contribute skill directories, resolved beside each entry or absolute', async () => {
	const folder = user_folders(auth_path).path;
	write(
		join(folder, 'bad.mjs'),
		`export default api => {
			api.register_skills('./unpublished');
			api.register_skills(' ');
		}`,
	);
	write(
		join(folder, 'review', 'index.js'),
		`export default api => {
			api.register_skills('./skills');
			api.register_skills('skills/');
			api.register_skills(api.cwd);
		}`,
	);
	const slot = load_user_extensions({ auth_path, cwd });
	await slot.ready;
	expect(slot.info().failed[0]?.error).toContain('skills directory');
	expect(slot.info().skill_dirs).toEqual([
		join(folder, 'review', 'skills'),
		cwd,
	]);
	slot.found.dispose();
	expect(slot.info().skill_dirs).toEqual([]);
});

test('a project extension loads only once the folder is trusted, and -e loads at once', async () => {
	const project = join(project_folders(cwd).path, 'p.ts');
	const named = join(cwd, 'named.ts');
	const questions = new Questions();

	const trust = new ProjectTrust({
		cwd,
		questions,
		store: open_trust_store(auth_path),
		setting: () => 'ask',
	});

	write(
		project,
		`export default api => api.register_command({
		name: 'late', description: 'After trust', run: () => 'Ready'
	});`,
	);
	write(named, 'export default () => {};');

	const slot = load_user_extensions({
		auth_path,
		cwd,
		extension_files: ['named.ts'],
		trust,
		questions,
	});

	await slot.ready;
	expect(slot.found.loaded).toEqual([named]);

	const labels: string[] = [];

	const stop = toStore(() => slot.commands).subscribe((list) => {
		labels.push(...list.map((command) => command.label));
	});

	expect(labels).not.toContain('/late');
	const pending = questions.pending;

	if (!pending) throw new Error('Expected a project trust question');
	questions.answer(pending.id, {
		kind: 'answered',
		picked: ['Trust this session only'],
	});
	await trust.allow('Load extensions', slot.found.signal);
	await slot.ready;
	flushSync();
	stop();
	expect(labels).toContain('/late');
	expect(slot.found.loaded).toEqual([named, project]);
	expect(extension_files(join(cwd, 'missing'))).toEqual([]);
});

test('disabled and untrusted code is never imported, even on fresh edits', async () => {
	const store = open_settings(':memory:');
	const saved = new ExtensionSettings(store);
	const folder = user_folders(auth_path).path;
	const named = join(cwd, 'named.mjs');
	const personal = join(folder, 'personal.mjs');
	const fresh = join(folder, 'new', 'index.js');
	const project = join(project_folders(cwd).path, 'project.mjs');
	const marker = join(cwd, 'imported');

	const script = `import { writeFileSync } from 'node:fs';
		writeFileSync(${JSON.stringify(marker)}, 'loaded');
		export default () => {};`;

	for (const file of [named, personal, fresh]) {
		saved.add(file, file, file);
		saved.toggle(file);
	}

	for (const file of [named, personal, project]) write(file, script);
	write(join(folder, 'failed.ts'), 'export default 1;');

	const extensions = new ExtensionSettings(store);

	const slot = load_user_extensions({
		auth_path,
		cwd,
		extensions,
		extension_files: [named],
	});

	await slot.ready;
	write(fresh, script);

	for (const path of [named, personal, project, fresh]) {
		const note = await slot.hooks.after!(
			{ name: 'write_file', input: { path } },
			{ text: 'saved', is_error: false },
			signal(),
		);

		expect(note).toBeUndefined();
	}

	expect(existsSync(marker)).toBe(false);
	expect(slot.found.loaded).toEqual([]);
	expect(extensions.list.map((row) => row.id)).not.toContain(project);
	expect(extensions.list).toContainEqual(
		expect.objectContaining({ id: fresh, active: false }),
	);
	extensions.toggle(named);
	const description = notice_text(slot.describe());
	expect(description).toContain(
		'named.mjs (-e): Off → On after /reload',
	);
	expect(description).toContain('failed.ts (user): On');
	expect(description).toContain('Failed:');
	expect(description).toContain('F2');
});

test('an edit check uses the same workspace and secrets and releases its temporary resources', async () => {
	const path = join(user_folders(auth_path).path, 'probe.mjs');
	const slot = load_user_extensions({ auth_path, cwd });
	await slot.ready;
	let runtime_url: string | undefined;
	await slot.found.register((api) => {
		runtime_url = api.runtime_url;
	});
	await slot
		.context(undefined, path)
		.secrets.set('key', 'test-value');
	write(
		path,
		`import { writeFileSync } from 'node:fs';
		export default async api => {
			if (await api.secrets.get('key') !== 'test-value') throw new Error('Missing key');
			if (api.runtime_url !== ${JSON.stringify(runtime_url)}) throw new Error('Wrong runtime URL');
			api.on('dispose', () => writeFileSync(api.cwd + '/probe', api.config_dir));
		}`,
	);

	const note = await slot.hooks.after!(
		{ name: 'edit_file', input: { path } },
		{ text: 'ok', is_error: false },
		signal(),
	);

	expect(note).toContain('still loads');
	expect(readFileSync(join(cwd, 'probe'), 'utf8')).toBe(
		dirname(auth_path),
	);
});

test('the documented examples confirm destructive commands and redact results', async () => {
	const confirm = documented_extension(cwd, 'confirm-destructive.ts');

	const questions = new Questions();

	const slot = load_user_extensions({
		auth_path,
		cwd,
		questions,
		extension_files: [
			confirm,
			documented_extension(cwd, 'redact.ts'),
		],
	});

	await slot.ready;
	expect(slot.found.failed).toEqual([]);

	expect(
		await slot.hooks.before!(
			{ name: 'run_command', input: { command: 'ls' } },
			signal(),
		),
	).toBeUndefined();

	const asked: string[] = [];

	const stop = questions.listen(() => {
		const ask = questions.pending;

		if (!ask) return;
		asked.push(ask.items[0].question);
		questions.answer(ask.id, { kind: 'answered', picked: ['No'] });
	});

	expect(
		await slot.hooks.before!(
			{ name: 'run_command', input: { command: 'git clean -fd' } },
			signal(),
		),
	).toBe(blocked_reason('The user declined this command.', confirm));
	stop();
	expect(asked[0]).toContain('git clean -fd');

	const token = `ghp_${'a1B2'.repeat(9)}`;
	write(join(cwd, '.env'), `GITHUB_TOKEN=${token}`);
	const tools = await create_workspace_tools(cwd);

	const read = async (hooks?: typeof slot.hooks) => {
		const { result } = await run_call(
			{
				type: 'toolCall',
				id: 'read',
				name: 'read',
				arguments: { path: '.env' },
			},
			{ messages: [], signal: signal(), on_event() {}, hooks },
			() => {},
			tools,
		);

		expect(result.isError).toBe(false);

		return result.content;
	};

	expect(await read()).toEqual([
		{ type: 'text', text: `GITHUB_TOKEN=${token}` },
	]);
	const masked = await read(slot.hooks);
	expect(masked).toMatchObject([
		{ type: 'text', text: expect.stringContaining('GITHUB_TOKEN=') },
	]);
	expect(JSON.stringify(masked)).not.toContain(token);
});

test('the coding-preferences example blocks what its rules name and lets the rest through', async () => {
	const slot = load_user_extensions({
		auth_path,
		cwd,
		extension_files: [
			documented_extension(cwd, 'coding-preferences.ts'),
		],
	});

	await slot.ready;
	expect(slot.found.failed).toEqual([]);

	const before = (name: string, input: HookedCall['input']) =>
		slot.hooks.before!({ name, input }, signal());

	expect(
		await before('run_command', { command: 'npm install' }),
	).toContain('Rule "use-pnpm": Use pnpm in this repo.');
	expect(
		await before('run_command', { command: 'pnpm install' }),
	).toBeUndefined();

	const effect = '$effect(() => {});';

	expect(
		await before('write_file', {
			path: 'a.svelte',
			contents: effect,
		}),
	).toContain('no-new-effect');
	expect(
		await before('edit_file', {
			path: 'a.svelte',
			old_text: 'a',
			new_text: effect,
		}),
	).toContain('no-new-effect');

	expect(
		await before('edit_file', {
			path: 'a.svelte',
			edits: [{ old_text: 'a', new_text: effect }],
		}),
	).toContain('no-new-effect');

	expect(
		await before('edit_file', {
			path: 'a.svelte',
			old_text: effect,
			new_text: '',
		}),
	).toBeUndefined();

	expect(
		await before('write_file', { path: 'a.ts', contents: effect }),
	).toBeUndefined();
	expect(await before('read', { path: 'a.svelte' })).toBeUndefined();

	expect(built_in_tool_names).toEqual(
		expect.arrayContaining([
			'run_command',
			'write_file',
			'edit_file',
		]),
	);
});

test('the published declarations only refer to types shipped beside them', () => {
	const entry = new URL(
		import.meta.resolve('@svarness/domain/harness-api'),
	);

	const root = new URL('../', entry).href;
	const files = new Set([entry.href]);

	for (const file of files) {
		const source = readFileSync(new URL(file), 'utf8');

		if (file === entry.href)
			expect(source).not.toMatch(/^(?:import|export) (?!type\b)/m);

		for (const [, path] of source.matchAll(
			/^(?:import|export) [^;]*?\bfrom ['"]([^'"]+)['"]/gm,
		)) {
			expect(path).toMatch(/^\.{1,2}\/[\w./-]+\.js$/);
			const dependency = new URL(path.replace(/\.js$/, '.ts'), file);
			expect(dependency.href.startsWith(root)).toBe(true);
			files.add(dependency.href);
		}
	}

	expect(files).toContain(new URL('./workspace.ts', entry).href);
});

test('an edited file loads as edited the next time, in the same process (/reload)', async () => {
	const file = join(user_folders(auth_path).path, 'say.ts');

	const reason = async () => {
		const slot = load_user_extensions({
			auth_path,
			cwd,
		});

		return slot.hooks.before!({ name: 'read', input: {} }, signal());
	};

	const saying = (word: string) =>
		`export default (svarness) => svarness.on('tool_call', () => ({ block: true, reason: '${word}' }));`;

	write(file, saying('first'));
	expect(await reason()).toBe(blocked_reason('first', file));

	write(file, saying('second'));
	utimesSync(file, new Date(), new Date(Date.now() + 5000));
	expect(await reason()).toBe(blocked_reason('second', file));
});
