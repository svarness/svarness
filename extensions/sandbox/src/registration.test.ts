import { writeFile } from 'node:fs/promises';
import type {
	ExtensionInput,
	ExtensionSetting,
	ExtensionSettingsGroup,
	WorkspaceManager,
} from 'svarness';
import { expect, onTestFinished, test, vi } from 'vite-plus/test';
import type { ProviderOptions } from './contracts.ts';
import register, {
	usage_detail,
	type Ready,
} from './registration.ts';
import { job_secrets_index_path } from './setup/keys.ts';
import { register_preferences } from './setup/preferences.ts';
import { sandbox_name } from './setup/workspace.ts';
import {
	create_offline_test_provider,
	offline_test_entry,
} from './testing/offline-provider.ts';
import {
	git_helpers,
	init_repo,
	put,
	run_git,
} from './testing/repo.ts';
import { test_config_dir, test_secrets } from './testing/secrets.ts';
import { stored_settings } from './testing/settings.ts';

function fields(saved: Record<string, string> = {}) {
	const registered = new Map<
		string,
		ExtensionSetting | ExtensionInput<string>
	>();

	let group: ExtensionSettingsGroup | undefined;

	return {
		api: {
			invalidate: vi.fn(),
			register_setting(
				field: ExtensionSetting | ExtensionInput<string>,
			) {
				expect(registered.has(field.key)).toBe(false);
				registered.set(field.key, field);

				return () => saved[field.key] ?? field.default;
			},
			register_settings_group(panel: ExtensionSettingsGroup) {
				expect(group).toBeUndefined();
				group = panel;
			},
		},
		group: () => group,
		registered,
		change: async (key: string, value: string) => {
			const field = registered.get(key)!;

			if ('options' in field)
				expect(field.options.map((option) => option.value)).toContain(
					value,
				);
			else {
				const error = field.validate?.(value);

				if (error) return error;
			}

			saved[key] = value;
			await group?.on_change?.(key);
		},
	};
}

test('one group reads all ten preferences and requests probes only for relevant changes', async () => {
	const { api, change, registered, group } = fields();
	const probe = vi.fn();
	const preferences = register_preferences(api, () => [], probe);
	expect(registered.size).toBe(10);

	for (const field of registered.values())
		expect(field.group).toBe(group()!.key);
	expect(preferences.settings()).toEqual(stored_settings);
	expect(preferences.user_files()).toBe(false);
	expect(preferences.prompt()).toBe(true);
	expect(await change('sandbox_images', 'broken')).toContain(
		'provider=image',
	);
	expect(preferences.settings().images).toBe('');
	await change('sandbox_size', '2');
	await change('sandbox_network', 'allow');
	await change('sandbox_sites', 'example.com');
	await change('sandbox_limit', '4');
	await change('sandbox_life', '24');
	await change('sandbox_user_files', 'on');
	await change('sandbox_prompt', 'off');
	expect(preferences.user_files()).toBe(true);
	expect(preferences.prompt()).toBe(false);
	expect(probe).not.toHaveBeenCalled();
	await change('sandbox_providers', 'offline-test');
	expect(probe).toHaveBeenCalledTimes(1);
	await change('sandbox_images', 'offline-test=dev');
	expect(probe).toHaveBeenCalledTimes(2);
	await change('sandbox_probe', 'weekly');
	expect(probe).toHaveBeenCalledTimes(3);
	expect(preferences.settings()).toEqual({
		providers: 'offline-test',
		images: 'offline-test=dev',
		size: '2',
		network: 'allow',
		sites: 'example.com',
		limit: '4',
		life: '24',
		probe: 'weekly',
	});
});

async function install({
	interactive = true,
	saved = {},
	config_dir = test_config_dir(),
	secrets = test_secrets(),
	local = false,
}: {
	interactive?: boolean;
	local?: boolean;
	saved?: Record<string, string>;
	config_dir?: string;
	secrets?: ReturnType<typeof test_secrets>;
} = {}) {
	const cwd = config_dir;
	const controls = fields(saved);
	let manager!: WorkspaceManager;
	let start!: Ready;
	const panel = vi.fn(async () => undefined);
	let started!: (event: { id: string }) => void;
	let ended!: () => void;
	let usage!: (name: string) => string | undefined;
	const tools: string[] = [];

	const list = vi.fn(async () => [
		{ name: sandbox_name(cwd, 'worker'), session: 'session' },
	]);

	const open = vi.fn(async () => {
		throw new Error('Offline image');
	});

	await register({
		cwd,
		config_dir: cwd,
		interactive,
		secrets,
		helpers: {
			...git_helpers,
			workspace() {
				throw new Error('Unexpected workspace');
			},
			async fetch_no_idle_timeout() {
				throw new Error('Unexpected HTTP');
			},
		},
		provided: () =>
			local
				? [offline_test_entry]
				: [
						{
							...offline_test_entry,
							load: async () => (options: ProviderOptions) => ({
								...create_offline_test_provider(options),
								open,
								list,
							}),
						},
					],
		on(
			...args:
				| ['ready', Ready]
				| ['session_start', typeof started]
				| ['session_end', typeof ended]
		) {
			if (args[0] === 'ready') start = args[1];

			if (args[0] === 'session_start') started = args[1];

			if (args[0] === 'session_end') ended = args[1];
		},
		notify: vi.fn(),
		register_command() {},
		register_tools(list) {
			tools.push(...list.map((tool) => tool.name));
		},
		register_usage_detail(read) {
			usage = read;
		},
		provide(key, value) {
			expect(key).toBe('workspace');
			manager = value;
		},
		...controls.api,
	});

	let report: readonly string[] = [];
	const finished = Promise.withResolvers<void>();

	const stop = controls.group()?.subscribe((_, lines = []) => {
		report = lines;

		if (lines[0]?.includes('Offline image')) finished.resolve();
	});

	if (stop) onTestFinished(stop);

	return {
		manager,
		controls,
		open,
		panel,
		usage,
		tools,
		ended,
		started,
		list,
		stop,
		report: () => report,
		finished: finished.promise,
		ready: () => {
			const result = start({
				ui: { panel, notify() {} },
				signal: new AbortController().signal,
			});

			started({ id: 'session' });

			return result;
		},
	};
}

test('registration reads saved provider keys from the secrets store', async () => {
	const secrets = test_secrets({
		daytona: 'saved_key',
		former: 'old',
	});

	const { manager, tools } = await install({ secrets });
	expect(manager.providers()).toEqual(['daytona']);
	expect(tools).toEqual([
		'sandbox_run',
		'sandbox_status',
		'sandbox_collect',
	]);
	expect(secrets.values.size).toBe(2);
});

test('saved Off is respected before ready; one due probe publishes progress and persists across reload', async () => {
	const config_dir = test_config_dir();

	const saved = {
		sandbox_providers: 'offline-test',
		sandbox_images: 'offline-test=dev',
		sandbox_probe: 'off',
		sandbox_prompt: 'off',
		sandbox_user_files: 'on',
	};

	const first = await install({ config_dir, saved });
	expect(first.manager.providers()).toEqual(['offline-test']);
	await first.ready();
	expect(first.list).not.toHaveBeenCalled();
	await first.controls.change('sandbox_user_files', 'off');
	await first.controls.change('sandbox_images', 'offline-test=next');
	expect(first.report()[0]).toContain('next │ not probed');
	expect(first.open).not.toHaveBeenCalled();
	await first.controls.change('sandbox_probe', 'change');
	expect(first.report()[0]).toBe('Probing now…');
	await first.finished;
	expect(first.controls.api.invalidate).toHaveBeenCalled();
	expect(first.open).toHaveBeenCalledOnce();
	expect(first.report()[0]).toContain('next │ not used');
	first.stop!();
	const next = await install({ config_dir, saved });
	await next.ready();
	await next.finished;
	expect(next.report()).toEqual(first.report());
	expect(next.open).not.toHaveBeenCalled();
});

test.each([true, false])(
	'saved recovery prompt respects interactive=%s',
	async (interactive) => {
		const instance = await install({
			interactive,
			saved: { sandbox_providers: 'offline-test' },
		});

		await instance.ready();
		expect(instance.panel).toHaveBeenCalledTimes(interactive ? 1 : 0);
		expect(instance.list).toHaveBeenCalledTimes(interactive ? 1 : 0);
		expect(instance.open).not.toHaveBeenCalled();
	},
);

test('usage only includes time billed for a workspace', async () => {
	const instance = await install();
	expect(instance.usage('other')).toBeUndefined();
	expect(usage_detail(1210)).toBe('sandbox 1.2s');
	expect(usage_detail(59950)).toBe('sandbox 1m 0s');
	expect(usage_detail(3662000)).toBe('sandbox 1h 1m 2s');
});

test('opening consults the live user-files choice and returns the workspace if tool setup fails', async () => {
	const dir = test_config_dir();
	await init_repo(dir);
	await put(dir, 'readme', 'hello');
	await run_git(dir, ['add', 'readme']);
	await run_git(dir, ['commit', '-qm', 'first']);

	const { manager, controls, usage } = await install({
		local: true,
		config_dir: dir,
		saved: {
			sandbox_providers: 'offline-test',
			sandbox_probe: 'off',
		},
	});

	const files = vi.fn(() => []);
	const open = () => manager.open('offline-test', 'worker', files);
	await expect(open()).rejects.toThrow('Unexpected workspace');
	expect(files).not.toHaveBeenCalled();
	expect(usage('worker')).toMatch(/^sandbox /);
	await controls.change('sandbox_user_files', 'on');
	await expect(open()).rejects.toThrow('Unexpected workspace');
	expect(files).toHaveBeenCalledOnce();
});

test('F2 Sandbox report shows saved provider keys and job secret names without values', async () => {
	const empty = await install();
	expect(empty.report()).toContain(
		'No provider keys saved (add with /sandbox key)',
	);

	const config_dir = test_config_dir();
	const secret_value = 'fw_hidden_secret_987';

	await writeFile(
		job_secrets_index_path(config_dir),
		JSON.stringify(['OPENAI_API_KEY', 'FIREWORKS_API_KEY']),
	);

	const secrets = test_secrets({
		daytona: 'dtn_hidden_provider_key',
		'job:FIREWORKS_API_KEY': secret_value,
		'job:OPENAI_API_KEY': 'sk_hidden_openai_key',
	});

	const populated = await install({ config_dir, secrets });
	const lines = populated.report();

	expect(lines).toContain(
		'Provider keys saved: daytona (manage with /sandbox key)',
	);
	expect(lines).toContain(
		'Job secrets saved: FIREWORKS_API_KEY, OPENAI_API_KEY (manage with /sandbox secret)',
	);
	expect(lines.join('\n')).not.toContain('dtn_hidden_provider_key');
	expect(lines.join('\n')).not.toContain(secret_value);
	expect(lines.join('\n')).not.toContain('sk_hidden_openai_key');
});
