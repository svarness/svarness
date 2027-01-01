import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { assert, expect, test } from 'vite-plus/test';
import { sandbox_command } from '../commands.ts';
import type { ExtensionSandboxProvider } from '../contracts.ts';
import {
	job_secrets_index_path,
	SandboxKeyStore,
} from '../setup/keys.ts';
import { SandboxSetup } from '../setup/session.ts';
import { parse_sandbox_settings } from '../setup/settings.ts';
import {
	create_offline_test_provider,
	offline_test_entry,
} from '../testing/offline-provider.ts';
import {
	git_helpers,
	init_repo,
	put,
	run_git,
} from '../testing/repo.ts';
import { test_config_dir, test_secrets } from '../testing/secrets.ts';
import { stored_settings } from '../testing/settings.ts';
import {
	check_job,
	collect_job,
	list_jobs,
	start_job,
} from './runner.ts';
import { jobs_store_path } from './store.ts';
import { sandbox_job_tools } from './tools.ts';

async function create_fake_svarness_bin(dir: string) {
	const bin = join(dir, 'bin');
	await mkdir(bin, { recursive: true });
	const script = join(bin, 'svarness');

	await writeFile(
		script,
		[
			'#!/bin/sh',
			'set -eu',
			'printf "%s\\n" "$@" > .svarness-job/seen-args.txt',
			'printf "%s" "${TEST_API_KEY:-}" > .svarness-job/seen-secret.txt',
			'echo "from sandbox" > result.txt',
			'git add result.txt',
			'git commit -qm "Autonomous change"',
			'echo "note on stderr" >&2',
			'printf \'{"reply":"Finished autonomous task.","cost_usd":0.42}\\n\'',
			'',
		].join('\n'),
	);
	await chmod(script, 0o755);

	return `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`;
}

async function setup_env() {
	const root = test_config_dir();
	const repo = join(root, 'repo');
	const config_dir = join(root, 'config');
	await mkdir(repo, { recursive: true });
	await mkdir(config_dir, { recursive: true });
	await init_repo(repo);
	await put(repo, 'README.md', 'hello\n');
	await run_git(repo, ['add', 'README.md']);
	await run_git(repo, ['commit', '-qm', 'initial']);

	const fake_path = await create_fake_svarness_bin(root);
	const auto_stops: { name: string; pid: number }[] = [];
	const stops: string[] = [];
	const seen_secrets: (readonly string[] | undefined)[] = [];

	const provider_entry: ExtensionSandboxProvider = {
		...offline_test_entry,
		load: async () => (options) => {
			seen_secrets.push(options.secrets);

			return create_offline_test_provider({
				...options,
				path: fake_path,
				on_auto_stop: (name, pid) => auto_stops.push({ name, pid }),
				on_stop: (name) => stops.push(name),
			});
		},
	};

	const setup = new SandboxSetup({
		cwd: repo,
		config_dir,
		helpers: git_helpers,
		store: new SandboxKeyStore(test_secrets()),
		sandbox: () =>
			parse_sandbox_settings({
				...stored_settings,
				providers: 'offline-test',
				probe: 'off',
			}),
	});

	setup.registered_providers = () => [provider_entry];

	return {
		repo,
		config_dir,
		setup,
		auto_stops,
		stops,
		seen_secrets,
	};
}

async function wait_for_finish(setup: SandboxSetup, id: string) {
	for (let attempt = 0; attempt < 60; attempt++) {
		const checked = await check_job(setup, id);

		if (checked.job.status !== 'running') return checked;
		await sleep(50);
	}

	throw new Error(`Job ${id} did not finish in time.`);
}

test('detached job lifecycle: start, auto-stop, status, collect branch without .svarness-job, never persist secrets', async () => {
	const { repo, config_dir, setup, auto_stops, stops, seen_secrets } =
		await setup_env();

	const secret_value = 'super-secret-api-key-999';
	const host_env = { TEST_API_KEY: secret_value };
	const tools = sandbox_job_tools(setup, host_env);
	const by_name = (name: string) =>
		tools.find((tool) => tool.name === name)!;

	const run_result = await by_name('sandbox_run').run(
		{
			prompt: 'Create result.txt and commit it',
			name: 'fix-one',
			model: 'fake/model',
			thinking: 'medium',
			max_cost: 1.5,
			secrets: ['PROJ_SECRET'],
			env_keys: ['TEST_API_KEY'],
		},
		new AbortController().signal,
	);

	expect(run_result.is_error).toBeFalsy();
	expect(run_result.text).toContain('Started detached sandbox job');
	expect(run_result.text).toContain('Auto-stop on process exit');
	expect(seen_secrets[0]).toEqual(['PROJ_SECRET']);
	expect(auto_stops).toHaveLength(1);
	expect(auto_stops[0].pid).toBeGreaterThan(0);

	// Secret values must never be written to sandbox-jobs.json.
	const store_file = jobs_store_path(config_dir);
	const stored_raw = await readFile(store_file, 'utf8');
	expect(stored_raw).not.toContain(secret_value);

	const id_match = /job ([a-f0-9]+) \(fix-one\)/.exec(
		run_result.text,
	);
	assert(id_match, `Missing job id in: ${run_result.text}`);
	const job_id = id_match[1];

	// Wait for the detached script to finish and verify status + auto-stop fallback.
	const checked = await wait_for_finish(setup, job_id);
	expect(checked.job.status).toBe('done');
	expect(checked.job.exit_code).toBe(0);
	expect(checked.job.cost_usd).toBe(0.42);
	expect(checked.reply).toBe('Finished autonomous task.');
	expect(checked.stderr_tail).toContain('note on stderr');
	expect(stops).toContain(checked.job.sandbox_name);

	// Verify sandbox_status tool and /sandbox jobs report.
	const status_result = await by_name('sandbox_status').run(
		{ id: job_id },
		new AbortController().signal,
	);

	expect(status_result.is_error).toBeFalsy();
	expect(status_result.text).toContain('$0.42');
	expect(status_result.text).toContain('Finished autonomous task.');

	const slash_jobs = await sandbox_command(
		'jobs',
		setup,
		async () => undefined,
		new AbortController().signal,
	);

	assert(
		typeof slash_jobs === 'object' &&
			slash_jobs !== null &&
			'sections' in slash_jobs,
	);
	expect(JSON.stringify(slash_jobs)).toContain('fix-one');

	// Verify the sandbox received the expected CLI flags and forwarded env var.
	const provider = await setup.provider_for('offline-test');
	const sandbox = await provider.open(checked.job.sandbox_name);
	const seen_args = (
		await sandbox.read_file('.svarness-job/seen-args.txt', 16_384)
	).content;
	const args_text = Buffer.from(seen_args).toString('utf8');
	expect(args_text).toContain('--approve');
	expect(args_text).toContain('--no-session');
	expect(args_text).toContain('--mode\njson');
	expect(args_text).toContain('--model\nfake/model');
	expect(args_text).toContain('--thinking\nmedium');
	expect(args_text).toContain('--max-cost\n1.5');
	expect(args_text).toContain('Create result.txt and commit it');

	const seen_secret = Buffer.from(
		(await sandbox.read_file('.svarness-job/seen-secret.txt', 4096))
			.content,
	).toString('utf8');
	expect(seen_secret).toBe(secret_value);

	// Collect pulls agents/fix-one, excludes .svarness-job, and destroys the sandbox.
	const collected = await by_name('sandbox_collect').run(
		{ id: job_id },
		new AbortController().signal,
	);

	expect(collected.is_error).toBeFalsy();
	expect(collected.text).toContain('Branch: agents/fix-one');
	expect(collected.text).toContain('was deleted');
	expect(await provider.exists(checked.job.sandbox_name)).toBe(false);

	const branch_files = await run_git(repo, [
		'ls-tree',
		'-r',
		'--name-only',
		'agents/fix-one',
	]);

	expect(branch_files.split('\n')).toContain('result.txt');
	expect(branch_files).not.toContain('.svarness-job');

	const stored_after = await readFile(store_file, 'utf8');
	expect(stored_after).not.toContain(secret_value);
	expect(stored_after).toContain('"status": "collected"');
});

test('collect with keep=true pulls branch and stops sandbox without deleting it', async () => {
	const { setup, stops } = await setup_env();

	const started = await start_job(
		setup,
		{ prompt: 'Make change', name: 'keep-me' },
		{ host_env: {} },
	);

	await wait_for_finish(setup, started.job.id);

	const collected = await collect_job(setup, started.job.id, {
		keep: true,
	});

	expect(collected.collected).toBe(true);
	expect(collected.branch).toBe('agents/keep-me');
	expect(collected.job.kept).toBe(true);

	const provider = await setup.provider_for('offline-test');
	expect(await provider.exists(started.job.sandbox_name)).toBe(true);
	expect(stops).toContain(started.job.sandbox_name);
});

test('missing env_keys fail before creating a sandbox', async () => {
	const { setup } = await setup_env();

	await expect(
		start_job(
			setup,
			{ prompt: 'Check', env_keys: ['UNSET_SECRET_VAR'] },
			{ host_env: {} },
		),
	).rejects.toThrow(
		'Environment variable UNSET_SECRET_VAR is not saved in /sandbox secret UNSET_SECRET_VAR and is not set in the host environment.',
	);

	const provider = await setup.provider_for('offline-test');
	expect(await provider.list()).toEqual([]);
});

test('start_job resolves env_keys from saved job secrets when host_env is empty and never writes values to json stores', async () => {
	const { config_dir, setup } = await setup_env();
	const secret_value = 'saved-job-secret-value-456';

	await setup.save_job_secret('TEST_API_KEY', secret_value);

	const started = await start_job(
		setup,
		{
			prompt: 'Use saved job secret',
			name: 'from-secret',
			env_keys: ['TEST_API_KEY'],
		},
		{ host_env: {} },
	);

	const checked = await wait_for_finish(setup, started.job.id);
	expect(checked.job.status).toBe('done');

	const provider = await setup.provider_for('offline-test');
	const sandbox = await provider.open(checked.job.sandbox_name);
	const seen_secret = Buffer.from(
		(await sandbox.read_file('.svarness-job/seen-secret.txt', 4096))
			.content,
	).toString('utf8');

	expect(seen_secret).toBe(secret_value);

	const jobs_raw = await readFile(
		jobs_store_path(config_dir),
		'utf8',
	);
	expect(jobs_raw).not.toContain(secret_value);

	const secrets_index_raw = await readFile(
		job_secrets_index_path(config_dir),
		'utf8',
	);
	expect(JSON.parse(secrets_index_raw)).toEqual(['TEST_API_KEY']);
	expect(secrets_index_raw).not.toContain(secret_value);
});

test('concurrent list_jobs preserves updates and left_over skips running jobs', async () => {
	const { setup } = await setup_env();

	const first = await start_job(
		setup,
		{ prompt: 'First job', name: 'job-a' },
		{ host_env: {} },
	);

	const second = await start_job(
		setup,
		{ prompt: 'Second job', name: 'job-b' },
		{ host_env: {} },
	);

	// Running detached jobs are not treated as abandoned leftovers by /sandbox clean.
	const left = await setup.left_over();
	expect(left.sandboxes).toEqual([]);

	for (let attempt = 0; attempt < 60; attempt++) {
		const listed = await list_jobs(setup);

		if (listed.every(({ job }) => job.status !== 'running')) break;
		await sleep(50);
	}

	const final_list = await list_jobs(setup);
	const by_id = new Map(
		final_list.map(({ job }) => [job.id, job.status]),
	);

	expect(by_id.get(first.job.id)).toBe('done');
	expect(by_id.get(second.job.id)).toBe('done');
});
