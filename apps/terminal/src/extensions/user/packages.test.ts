import { parse_launch } from '@svarness/app/args';
import { run_package_command } from '@svarness/app/extensions/packages';
import { Questions } from '@svarness/app/questions';
import { ExtensionSettings } from '@svarness/app/settings/extension/settings.svelte';
import { ProjectTrust } from '@svarness/app/trust';
import { default_auth_path, open_trust_store } from '@svarness/model';
import { notice_text } from '@svarness/presentation';
import { open_settings } from '@svarness/settings';
import { open_database } from '@svarness/sqlite';
import { temp_folder } from '@svarness/test-support';
import {
	existsSync,
	mkdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import { load_user_extensions } from './index.ts';

function package_workspace() {
	const root = temp_folder('svarness-packages-');

	const cwd = join(root, 'work');
	mkdirSync(cwd);
	vi.stubEnv('XDG_CONFIG_HOME', join(root, 'config'));
	const auth_path = default_auth_path();
	const db = open_database(':memory:');
	const settings = open_settings(db);
	onTestFinished(() => {
		db.close();
		vi.unstubAllEnvs();
	});

	const questions = new Questions();

	const trust = new ProjectTrust({
		cwd,
		questions,
		store: open_trust_store(auth_path),
		setting: () => 'ask',
	});

	const marker = join(root, 'imported');

	const publish = {
		version: '1.0.0',
		entries: ['./index.mjs'],
		companions: new Map<string, string[]>(),
	};

	const fetch = vi.fn(
		async (tree: string, name: string, pin?: string) => {
			const dir = join(tree, 'node_modules', name);
			mkdirSync(dir, { recursive: true });
			const version = pin ?? publish.version;
			writeFileSync(
				join(dir, 'package.json'),
				JSON.stringify({
					name,
					version,
					svarness: {
						extensions: publish.entries,
						companions: publish.companions.get(name),
					},
				}),
			);
			writeFileSync(
				join(dir, 'version.mjs'),
				`export default ${JSON.stringify(version)}`,
			);
			writeFileSync(
				join(dir, 'index.mjs'),
				`
			import version from './version.mjs';
			import { writeFileSync } from 'node:fs';
			writeFileSync(${JSON.stringify(marker)}, version);
			export default api => {
				const mode = api.register_setting({key:'mode', label:'Mode', hint:'Choose', default:'a', options:[{value:'a',label:'A'},{value:'b',label:'B'}]});
				api.register_command({name:'pkg', description:'Check the package', run:()=>version + ':' + mode()});
				api.register_skills('./skills');
			};`,
			);
		},
	);

	function run(...args: string[]) {
		const launch = parse_launch(args, cwd);

		if (launch.kind !== 'packages')
			throw new Error('Expected a package command');

		return run_package_command(launch, fetch);
	}

	async function load() {
		const extensions = new ExtensionSettings(settings);

		const slot = load_user_extensions({
			cwd,
			auth_path,
			extensions,
			trust,
			questions,
		});

		onTestFinished(() => slot.found.dispose());
		await slot.ready;

		return { slot, extensions };
	}

	return { run, load, fetch, marker, publish, questions, trust, cwd };
}

const source = 'npm:@example/hello';

test('companions follow their owners, sharing nested packages without duplicate installs', async () => {
	const { run, publish, fetch } = package_workspace();
	publish.companions.set('@example/hello', ['npm:screen']);
	publish.companions.set('screen', ['npm:input']);
	publish.companions.set('other', ['npm:input']);
	await run('install', source);
	await run('install', 'npm:other');
	expect(fetch).toHaveBeenCalledTimes(4);
	await run('remove', source);
	expect(await run('list')).not.toContain('npm:screen');
	expect(await run('list')).toContain('npm:input');
	publish.companions.delete('other');
	await run('update', 'npm:other');
	expect(await run('list')).not.toContain('npm:input');
});

test('updates retry a failed companion download and respect an explicit pin', async () => {
	const { run, publish, fetch } = package_workspace();
	publish.companions.set('@example/hello', ['npm:screen']);
	fetch
		.mockImplementationOnce(fetch.getMockImplementation()!)
		.mockRejectedValueOnce(new Error('offline'));
	expect(await run('install', source)).toContain('offline');
	expect(await run('update', source)).toContain('npm:screen');
	await run('install', 'npm:screen@1.0.0');
	publish.version = '2.0.0';
	await run('update', source);
	await run('remove', source);
	expect(await run('list')).toBe('npm:screen@1.0.0 (pinned)');
});

test('project packages wait for trust, are separate from personal installs and never run npm on load', async () => {
	const { run, load, marker, questions, trust, fetch } =
		package_workspace();

	await run('install', source, '--project');
	expect(await run('list')).not.toContain(source);
	expect(await run('list', '--project')).toContain(source);
	const { slot } = await load();
	expect(slot.found.loaded).toEqual([]);
	expect(slot.info().skill_dirs).toEqual([]);
	expect(existsSync(marker)).toBe(false);
	questions.answer(questions.pending!.id, {
		kind: 'answered',
		picked: ['Trust this session only'],
	});
	await trust.allow('Load extensions', slot.found.signal);
	await slot.ready;
	expect(notice_text(slot.describe())).toContain(
		`${source}@1.0.0 (project): On`,
	);
	expect(slot.info().skill_dirs).toEqual([
		join(dirname(slot.found.loaded[0]), 'skills'),
	]);
	expect(slot.info().names?.[slot.found.loaded[0]]).toBe(
		`${source}@1.0.0`,
	);
	expect(await slot.run('pkg', '')).toEqual({
		kind: 'message',
		text: '1.0.0:a',
	});
	expect(fetch).toHaveBeenCalledTimes(1);
	await run('remove', source, '--project');
	expect((await load()).slot.found.loaded).toEqual([]);
});

test('pinned packages stay put; updates reload relative imports and keep switches, settings, storage and secrets', async () => {
	const { run, load, publish, fetch, marker } = package_workspace();
	await run('install', `${source}@1.0.0`);
	expect(await run('update')).toContain('pinned');
	expect(fetch).toHaveBeenCalledTimes(1);
	const { slot, extensions } = await load();

	const context = (active: typeof slot) =>
		active.context(undefined, active.found.loaded[0]);

	const before = context(slot);
	await before.secrets.set('key', 'test-value');
	before.storage.set('mode', { last: 'a' });
	const choice = extensions.rows[1];

	if (choice.kind === 'extension') choice.cycle(1);
	expect(extensions.rows[0]).toMatchObject({
		label: 'Hello',
		hint: expect.stringContaining(`${source}@1.0.0 (user)`),
	});
	const id = extensions.list[0].id;
	extensions.toggle(id);
	await run('install', source);
	publish.version = '2.0.0';
	await run('update', source);
	rmSync(marker);
	const disabled = await load();
	expect(existsSync(marker)).toBe(false);
	expect(disabled.slot.found.loaded).toEqual([]);
	expect(disabled.slot.info().skill_dirs).toEqual([]);
	expect(notice_text(disabled.slot.describe())).toContain(
		`${source}@2.0.0 (user): Off`,
	);
	disabled.extensions.toggle(id);
	const next = await load();
	expect(await next.slot.run('pkg', '')).toEqual({
		kind: 'message',
		text: '2.0.0:b',
	});
	const after = context(next.slot);
	expect(after.storage.get('mode')).toEqual({ last: 'a' });
	expect(await after.secrets.get('key')).toBe('test-value');
});

test('invalid updates do not replace the working installation or run its code', async () => {
	const { run, load, publish, marker } = package_workspace();
	await run('install', source);
	publish.version = '2.0.0';

	for (const entries of [
		[],
		['../escape.js'],
		['/tmp/other.js'],
		['index.mjs', './index.mjs'],
		['missing.js'],
		['index.ts'],
	]) {
		publish.entries = entries;
		await expect(run('update')).rejects.toThrow();
	}

	expect(existsSync(marker)).toBe(false);
	expect(await run('list')).toBe(`${source}@1.0.0`);
	expect((await load()).slot.found.loaded).toHaveLength(1);
});

test('a broken package is reported without hiding other entries or running npm again', async () => {
	const { run, load, publish, fetch } = package_workspace();
	await run('install', source);
	const first = await load();
	const [file] = first.slot.found.loaded;
	writeFileSync(join(file, '..', 'package.json'), '{}');
	publish.entries = ['./index.mjs', './version.mjs'];
	await run('install', 'npm:other');
	const { slot, extensions } = await load();
	expect(notice_text(slot.describe())).toContain(
		'svarness.extensions',
	);
	expect(notice_text(slot.describe())).toContain('default export');
	expect(slot.commands.map((command) => command.label)).toContain(
		'/pkg',
	);
	expect(extensions.list).toHaveLength(2);
	expect(fetch).toHaveBeenCalledTimes(2);
});

test('project storage cannot redirect package operations through a symlink', async () => {
	const { run, cwd, fetch } = package_workspace();
	symlinkSync(cwd, join(cwd, '.svarness'), 'dir');
	await expect(run('install', source, '--project')).rejects.toThrow(
		'directory',
	);
	expect(fetch).not.toHaveBeenCalled();
});
