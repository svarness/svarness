import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { assert, expect, test, vi } from 'vite-plus/test';
import { sandbox_command } from './commands.ts';
import type { ProviderEntry } from './contracts.ts';
import {
	job_secrets_index_path,
	SandboxKeyStore,
} from './setup/keys.ts';
import { SandboxSetup } from './setup/session.ts';
import { parse_sandbox_settings } from './setup/settings.ts';
import {
	create_offline_test_provider,
	offline_test_entry,
} from './testing/offline-provider.ts';
import { git_helpers } from './testing/repo.ts';
import {
	test_config_dir,
	test_key_store,
	test_secrets,
} from './testing/secrets.ts';
import { stored_settings } from './testing/settings.ts';

const probe = async (
	_entry: ProviderEntry,
	{ image }: { image: string },
) => ({
	contents: 'Debian. Tools: git, tar.',
	missing: image === 'bare' ? ['git'] : [],
	error: null,
	note: null,
});

function setup(text: Partial<typeof stored_settings> = {}) {
	return new SandboxSetup({
		helpers: git_helpers,
		store: new SandboxKeyStore(test_secrets()),
		config_dir: test_config_dir(),
		cwd: '/work',
		sandbox: () =>
			parse_sandbox_settings({ ...stored_settings, ...text }),
		probe,
	});
}

const run = (
	args: string,
	s: SandboxSetup,
	panel: Parameters<typeof sandbox_command>[2] = async () => {
		throw new Error('Unexpected panel');
	},
) => sandbox_command(args, s, panel, new AbortController().signal);

function status_text(s: SandboxSetup, args = '') {
	const report = run(args, s);

	assert(
		report instanceof Object && 'sections' in report,
		'Expected a sandbox report',
	);

	return report.sections
		.flatMap((section) => [
			section.text,
			...(section.rows ?? []).map((row) =>
				[row.label, row.value].filter(Boolean).join(': '),
			),
		])
		.join('\n');
}

test('/sandbox says which providers agents may use, never a key', async () => {
	const s = setup();

	expect(status_text(s)).toContain(
		'Daytona (daytona): no key: /sandbox key daytona',
	);

	await s.save('daytona', 'dtn_secret');

	const status = status_text(s, 'status');

	expect(status).toContain(
		"Daytona (daytona): ready │ network: open (the provider's default access)",
	);
	expect(status).toContain('extension secrets file');
	expect(status).not.toContain('dtn_secret');
});

test('/sandbox key chooses a provider and retries without exposing the key', async () => {
	const s = setup();
	const prompts: string[] = [];

	const result = await run('key', s, async (spec) => {
		prompts.push(spec.kind);

		if (spec.kind === 'pick') return 'docker-cloud';

		if (!spec.error) return 'invalid-secret';
		expect(spec.error).toContain('A Docker Cloud key');
		expect(JSON.stringify(spec)).not.toContain('invalid-secret');

		return 'person:example';
	});

	expect(prompts).toEqual(['pick', 'secret', 'secret']);
	expect(result).not.toContain('person:example');
	expect(s.keys()).toEqual({ 'docker-cloud': 'person:example' });
	await expect(run('key fake', s)).rejects.toThrow(
		'No sandbox provider fake',
	);
	await expect(s.save('daytona', '')).rejects.toThrow(
		'Daytona needs a key.',
	);
});

test('/sandbox forget removes the stored key', async () => {
	const s = setup();

	await s.save('daytona', 'dtn_secret');
	expect(await run('forget daytona', s)).toMatch(
		/^Removed the stored daytona key/,
	);
	expect(s.keys()).toEqual({});
	expect(await run('forget daytona', s)).toBe(
		'No daytona key was stored.',
	);
});

test('a network the provider cannot keep is shown as the reason', () => {
	const s = setup({ providers: 'offline-test', network: 'none' });
	s.registered_providers = () => [offline_test_entry];

	expect(status_text(s)).toContain(
		'Offline test provider (offline-test): cannot keep the Sandbox network setting (none)',
	);
});

test('a provider id that no longer exists in the settings is ignored and named', async () => {
	const s = setup({ providers: 'fake, daytona' });

	await s.save('daytona', 'dtn_secret');

	const status = status_text(s);

	expect(status).toContain('Daytona (daytona): ready');
	expect(status).toContain(
		'Not a sandbox provider, so ignored in Sandbox providers (F2): fake. Providers: docker-cloud, daytona.',
	);
	expect(status).not.toContain('(fake)');
	expect(s.plan()?.ready.map((r) => r.entry.id)).toEqual(['daytona']);
});

test('a provider with no default image is shown as needing one', async () => {
	const s = setup();

	await s.save('docker-cloud', 'someone:dckr_pat_SECRET');

	expect(status_text(s)).toContain(
		'Docker Cloud Sandboxes (docker-cloud): no image: Sandbox images (F2)',
	);

	const named = setup({ images: 'docker-cloud=node:22-alpine' });

	await named.save('docker-cloud', 'someone:dckr_pat_SECRET');

	expect(status_text(named)).toContain(
		'Docker Cloud Sandboxes (docker-cloud): ready',
	);
});

test('only explicit selection enables a keyless provider, never an old stored key', async () => {
	const { id } = offline_test_entry;
	const seen: (string | undefined)[] = [];

	const settings = parse_sandbox_settings({
		...stored_settings,
		images: `${id}=base`,
	});

	const secrets = test_secrets({ [id]: 'stale' });
	const store = await test_key_store(secrets, [id]);

	const s = new SandboxSetup({
		helpers: git_helpers,
		store,
		config_dir: test_config_dir(),
		cwd: '/work',
		sandbox: () => settings,
		probe: async (entry, options) => {
			seen.push(options.key);

			return probe(entry, options);
		},
	});

	s.registered_providers = () => [
		{
			...offline_test_entry,
			load: async () => {
				const create = await offline_test_entry.load();

				return (options) => {
					seen.push(options.key);

					return create(options);
				};
			},
		},
	];
	expect(s.places().providers()).toEqual([]);
	expect(status_text(s)).toContain(
		`add ${id} to Sandbox providers (F2)`,
	);
	expect(await s.probes.run()).toBe(0);
	await s.left_over();
	expect(seen).toEqual([]);
	settings.providers = [id];
	await expect(run(`key ${id}`, s)).rejects.toThrow(
		'No sandbox provider',
	);
	expect(s.plan()?.ready[0].options.key).toBeUndefined();
	expect(await s.probes.run()).toBe(1);
	await s.left_over();
	expect(seen).toEqual([undefined, undefined]);
});

test('recovery after restart uses an unselected provider key', async () => {
	const config_dir = test_config_dir();
	const secrets = test_secrets({ former: 'saved' });
	const create = vi.fn(create_offline_test_provider);

	const former: ProviderEntry = {
		...offline_test_entry,
		id: 'former',
		key: { format: 'test key' },
		load: async () => create,
	};

	const restart = async () =>
		new SandboxSetup({
			helpers: git_helpers,
			store: await test_key_store(secrets, ['former']),
			config_dir,
			cwd: '/work',
			sandbox: () =>
				parse_sandbox_settings({
					...stored_settings,
					providers: 'other',
				}),
			builtins: [former],
		});

	const current = await restart();
	expect(current.places().providers()).toEqual([]);
	await current.left_over();
	expect(create).toHaveBeenCalledWith(
		expect.objectContaining({ key: 'saved' }),
	);
	await run('forget former', current);
	await (await restart()).left_over();
	expect(create).toHaveBeenCalledOnce();
});

test('clean-up with no keys asks no provider', async () => {
	expect(await setup().left_over()).toEqual({
		sandboxes: [],
		failed: [],
	});
	expect(
		await run('clean', setup(), async (spec, signal) => {
			expect(spec.kind).toBe('busy');

			return new Promise((resolve) =>
				signal?.addEventListener('abort', () => resolve(undefined)),
			);
		}),
	).toBe('No sandboxes left from this workspace.');
	expect(() => run('nope', setup())).toThrow('Usage:');
});

async function idle(s: SandboxSetup) {
	while (s.probes.running) await sleep(5);
}

test('/sandbox probe needs listed images, and saving a key probes them in the background', async () => {
	expect(() => run('probe', setup())).toThrow('No images to probe');

	const s = setup({ images: 'docker-cloud=bare, docker-cloud=good' });

	await s.save('docker-cloud', 'someone:dckr_pat_SECRET');
	await idle(s);

	const status = status_text(s);

	expect(status).toContain(
		'docker-cloud › bare │ not used: no git, which the hand-in runs',
	);
	expect(status).toContain(
		'docker-cloud › good │ passed: Debian. Tools: git, tar.',
	);
	expect(status).toContain(
		"Docker Cloud Sandboxes (docker-cloud): ready │ network: open (the provider's default access) │ image good: Debian. Tools: git, tar.",
	);
	expect(status).not.toContain('SECRET');
	expect(s.plan()?.ready[0].options.image).toBe('good');
});

test('/sandbox probe probes again what On change would leave', async () => {
	const s = setup({ images: 'docker-cloud=good' });

	await s.save('docker-cloud', 'someone:dckr_pat_SECRET');
	await idle(s);

	const before = s.probes.results['docker-cloud'].good.at;

	await sleep(5);
	expect(run('probe', s)).toContain('in the background');
	await idle(s);
	expect(s.probes.results['docker-cloud'].good.at).toBeGreaterThan(
		before,
	);
});

test('/sandbox secret saves, lists, shows in /sandbox, and forgets without writing values to sandbox-secrets.json', async () => {
	const secrets = test_secrets();
	const config_dir = test_config_dir();
	const s = new SandboxSetup({
		helpers: git_helpers,
		store: new SandboxKeyStore(secrets),
		config_dir,
		cwd: '/work',
		sandbox: () => parse_sandbox_settings(stored_settings),
		probe,
	});

	expect(run('secret', s)).toContain('/sandbox secret <NAME>');

	const secret_value = 'fw_super_secret_value_123';
	const prompts: string[] = [];

	const saved = await run(
		'secret FIREWORKS_API_KEY',
		s,
		async (spec) => {
			prompts.push(spec.kind);
			expect(spec.kind).toBe('secret');

			return secret_value;
		},
	);

	expect(prompts).toEqual(['secret']);
	expect(saved).toContain('FIREWORKS_API_KEY');
	expect(saved).not.toContain(secret_value);
	expect(secrets.values.get('job:FIREWORKS_API_KEY')).toBe(
		secret_value,
	);
	expect(s.job_secret_names()).toEqual(['FIREWORKS_API_KEY']);
	expect(s.job_secret('FIREWORKS_API_KEY')).toBe(secret_value);

	const index_raw = await readFile(
		job_secrets_index_path(config_dir),
		'utf8',
	);
	expect(JSON.parse(index_raw)).toEqual(['FIREWORKS_API_KEY']);
	expect(index_raw).not.toContain(secret_value);

	const list_report = run('secret', s);
	assert(
		list_report instanceof Object && 'sections' in list_report,
		'Expected a job secrets report',
	);
	expect(JSON.stringify(list_report)).toContain('FIREWORKS_API_KEY');
	expect(JSON.stringify(list_report)).not.toContain(secret_value);

	const status = status_text(s);
	expect(status).toContain('FIREWORKS_API_KEY: saved');
	expect(status).not.toContain(secret_value);

	// Reload drops stale names whose secret no longer exists in ExtensionSecrets.
	await s.save_job_secret('STALE_KEY', 'stale_secret_value');
	secrets.values.delete('job:STALE_KEY');
	const reloaded = new SandboxSetup({
		helpers: git_helpers,
		store: new SandboxKeyStore(secrets),
		config_dir,
		cwd: '/work',
		sandbox: () => parse_sandbox_settings(stored_settings),
		probe,
	});
	await reloaded.load_keys();
	expect(reloaded.job_secret_names()).toEqual(['FIREWORKS_API_KEY']);
	expect(
		JSON.parse(
			await readFile(job_secrets_index_path(config_dir), 'utf8'),
		),
	).toEqual(['FIREWORKS_API_KEY']);

	// Forget removes both secret and index entry.
	expect(
		await run('secret forget FIREWORKS_API_KEY', reloaded),
	).toMatch(/^Removed job secret FIREWORKS_API_KEY/);
	expect(secrets.values.has('job:FIREWORKS_API_KEY')).toBe(false);
	expect(reloaded.job_secret_names()).toEqual([]);
	expect(await run('secret forget FIREWORKS_API_KEY', reloaded)).toBe(
		'No job secret FIREWORKS_API_KEY was saved.',
	);

	// Invalid names and extra arguments fail with clear usage.
	expect(() => run('secret forget', s)).toThrow(
		'Usage: /sandbox secret [NAME | forget <NAME>]',
	);
	expect(() => run('secret A B', s)).toThrow(
		'Usage: /sandbox secret [NAME | forget <NAME>]',
	);
	await expect(run('secret 123BAD', s)).rejects.toThrow(
		'Usage: /sandbox secret [NAME | forget <NAME>]',
	);
});
