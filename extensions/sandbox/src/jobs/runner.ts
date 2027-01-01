import { randomBytes } from 'node:crypto';
import * as v from 'valibot';
import {
	sandbox_base_ref,
	sandbox_head_ref,
} from '../agent-workspace.ts';
import type { Sandbox } from '../contracts.ts';
import { error_text, quote } from '../files.ts';
import { ref_commit, repository_top, run_git } from '../git.ts';
import {
	hand_back,
	return_changes,
	type HandBack,
} from '../hand/back.ts';
import { baseline_ref, hand_in } from '../hand/in.ts';
import { env_var_name } from '../setup/keys.ts';
import type { SandboxSetup } from '../setup/session.ts';
import { sandbox_name } from '../setup/workspace.ts';
import { shell_step, write_sandbox_file } from '../transfer.ts';
import {
	find_job,
	jobs_store_path,
	list_stored_jobs,
	upsert_job,
	type SandboxJob,
} from './store.ts';

const job_dir = '.svarness-job';
const job_name_pattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;
const max_output_read_bytes = 512 * 1024;
const max_summary_chars = 2000;

const json_output_schema = v.object({
	reply: v.optional(v.string()),
	session_id: v.optional(v.string()),
	cost_usd: v.optional(v.number()),
});

export type StartJobInput = {
	prompt: string;
	name?: string;
	provider?: string;
	model?: string;
	thinking?: string;
	max_cost?: number;
	secrets?: readonly string[];
	env_keys?: readonly string[];
};

export type StartJobResult = {
	job: SandboxJob;
	auto_stop_armed: boolean;
	notes: string[];
};

export type JobCheckResult = {
	job: SandboxJob;
	reply?: string;
	stderr_tail?: string;
	error?: string;
};

export type CollectJobResult = {
	collected: boolean;
	job: SandboxJob;
	reply?: string;
	stderr_tail?: string;
	branch?: string;
	commits?: number;
	diffstat?: string;
	delete_error?: string;
	message?: string;
};

export type RunnerOptions = {
	signal?: AbortSignal;
	host_env?: Readonly<Record<string, string | undefined>>;
};

function resolve_env(
	keys: readonly string[] | undefined,
	setup: SandboxSetup,
	host_env: Readonly<Record<string, string | undefined>>,
): Record<string, string> | undefined {
	if (!keys?.length) return undefined;
	const resolved: Record<string, string> = {};

	for (const key of keys) {
		if (!env_var_name.test(key))
			throw new Error(`Invalid env_keys entry: ${key}`);
		const saved = setup.job_secret(key);
		const value =
			saved !== undefined && saved !== '' ? saved : host_env[key];

		if (value === undefined || value === '')
			throw new Error(
				`Environment variable ${key} is not saved in /sandbox secret ${key} and is not set in the host environment.`,
			);
		resolved[key] = value;
	}

	return resolved;
}

function build_run_script(
	root: string,
	options: Pick<StartJobInput, 'model' | 'thinking' | 'max_cost'>,
) {
	const flags = [
		'--workspace',
		quote(root),
		'--approve',
		'--no-session',
		'--mode',
		'json',
	];

	if (options.model) flags.push('--model', quote(options.model));

	if (options.thinking)
		flags.push('--thinking', quote(options.thinking));

	if (options.max_cost !== undefined)
		flags.push('--max-cost', quote(String(options.max_cost)));

	return [
		'#!/bin/sh',
		`printf '%s\\n' "$$" > ${job_dir}/pid`,
		'if command -v svarness >/dev/null 2>&1; then',
		'  set -- svarness',
		'elif command -v npx >/dev/null 2>&1; then',
		'  set -- npx --yes svarness',
		'else',
		`  printf '%s\\n' 'svarness is not installed and npx is unavailable in this sandbox.' > ${job_dir}/stderr.log`,
		`  printf '127\\n' > ${job_dir}/exit.tmp`,
		`  mv ${job_dir}/exit.tmp ${job_dir}/exit`,
		'  exit 127',
		'fi',
		`"$@" ${flags.join(' ')} -- "$(cat ${job_dir}/prompt.txt)" > ${job_dir}/output.json 2> ${job_dir}/stderr.log`,
		'code=$?',
		`printf '%s\\n' "$code" > ${job_dir}/exit.tmp`,
		`mv ${job_dir}/exit.tmp ${job_dir}/exit`,
		'exit "$code"',
		'',
	].join('\n');
}

function parse_job_output(raw: string): {
	reply?: string;
	cost_usd?: number;
} {
	const trimmed = raw.trim();

	if (!trimmed) return {};

	const candidates = [
		trimmed,
		trimmed.split('\n').at(-1)?.trim() ?? '',
	];

	for (const candidate of candidates) {
		if (!candidate) continue;

		try {
			const parsed = v.safeParse(
				json_output_schema,
				JSON.parse(candidate),
			);

			if (parsed.success)
				return {
					reply: parsed.output.reply,
					cost_usd: parsed.output.cost_usd,
				};
		} catch {}
	}

	return { reply: trimmed };
}

async function read_job_artifacts(
	sandbox: Sandbox,
	signal?: AbortSignal,
) {
	const probe = await sandbox.shell(
		[
			`if [ -f ${job_dir}/exit ]; then`,
			`  printf 'STATE=exited\\nEXIT=%s\\n' "$(cat ${job_dir}/exit)"`,
			`elif [ -f ${job_dir}/pid ] && kill -0 "$(cat ${job_dir}/pid)" 2>/dev/null; then`,
			`  printf 'STATE=running\\n'`,
			'else',
			`  printf 'STATE=lost\\n'`,
			'fi',
		].join('\n'),
		{ signal },
	);

	let state: 'running' | 'exited' | 'lost' = 'lost';
	let exit_code: number | null = null;

	for (const line of probe.stdout.split('\n')) {
		if (line === 'STATE=running') state = 'running';
		else if (line === 'STATE=exited') state = 'exited';
		else if (line.startsWith('EXIT=')) {
			const parsed = Number(line.slice(5).trim());
			exit_code = Number.isFinite(parsed) ? parsed : null;
		}
	}

	let reply: string | undefined;
	let cost_usd: number | undefined;

	try {
		const file = await sandbox.read_file(
			`${job_dir}/output.json`,
			max_output_read_bytes,
			signal,
		);
		const parsed = parse_job_output(
			Buffer.from(file.content).toString('utf8'),
		);

		reply = parsed.reply;
		cost_usd = parsed.cost_usd;
	} catch {}

	const tail = await sandbox.shell(
		`[ -f ${job_dir}/stderr.log ] && tail -n 40 ${job_dir}/stderr.log || true`,
		{ signal },
	);

	const stderr_tail = tail.stdout.trim() || undefined;

	return { state, exit_code, reply, cost_usd, stderr_tail };
}

async function resolve_workspace(setup: SandboxSetup) {
	try {
		return (await repository_top(setup.cwd, setup.helpers)).cwd;
	} catch {
		return setup.cwd;
	}
}

export async function start_job(
	setup: SandboxSetup,
	input: StartJobInput,
	options: RunnerOptions = {},
): Promise<StartJobResult> {
	const { signal, host_env = process.env } = options;
	const prompt = input.prompt.trim();

	if (!prompt) throw new Error('Job prompt cannot be empty.');

	if (
		input.max_cost !== undefined &&
		(!Number.isFinite(input.max_cost) || input.max_cost <= 0)
	)
		throw new Error('max_cost must be a positive number.');

	const id = randomBytes(4).toString('hex');
	const name = input.name?.trim() || `job-${id}`;

	if (!job_name_pattern.test(name))
		throw new Error(
			'Job name must be 1 to 32 letters, digits, - or _ starting with a letter or digit.',
		);

	const env = resolve_env(input.env_keys, setup, host_env);

	let top;

	try {
		top = await repository_top(setup.cwd, setup.helpers);
	} catch {
		throw new Error(
			'A sandbox job needs a git repository, and this folder is not in one.',
		);
	}

	const branch = `agents/${name}`;
	await run_git(top, ['check-ref-format', '--branch', branch]);

	if (await ref_commit(top, `refs/heads/${branch}`))
		throw new Error(
			`The branch ${branch} already exists. Choose a different name or remove that branch first.`,
		);

	const opened_provider = await setup.open_provider(input.provider, {
		secrets: input.secrets,
	});

	const sbx_name = sandbox_name(top.cwd, name);

	if (await opened_provider.provider.exists(sbx_name))
		throw new Error(
			`Sandbox ${sbx_name} already exists at ${opened_provider.id}. Choose a different name or collect/clean it first.`,
		);

	const sandbox = await opened_provider.provider.open(
		sbx_name,
		signal,
	);

	const notes: string[] = [];
	let pid: number | undefined;
	let auto_stop_armed = false;
	let refs_written = false;

	try {
		const handed = await hand_in({
			helpers: setup.helpers,
			repo: top.cwd,
			sandbox,
			name,
			signal,
		});

		await run_git(top, ['update-ref', '--stdin', '-z'], {
			input: `update ${sandbox_base_ref(sbx_name)}\0${handed.snapshot}\0\0update ${sandbox_head_ref(sbx_name)}\0${handed.head}\0\0`,
		});
		refs_written = true;

		notes.push(handed.history.note);

		if (handed.note) notes.push(handed.note);

		await shell_step(
			sandbox,
			`mkdir -p .git/info ${job_dir} && (grep -qxF '${job_dir}' .git/info/exclude 2>/dev/null || printf '\\n${job_dir}\\n' >> .git/info/exclude)`,
			signal,
			'prepare job metadata',
		);

		await write_sandbox_file(
			sandbox,
			`${sandbox.root}/${job_dir}/prompt.txt`,
			new TextEncoder().encode(prompt),
			signal,
		);

		await write_sandbox_file(
			sandbox,
			`${sandbox.root}/${job_dir}/run.sh`,
			new TextEncoder().encode(build_run_script(sandbox.root, input)),
			signal,
		);

		const launched = await sandbox.shell(
			[
				`chmod +x ${job_dir}/run.sh`,
				`rm -f ${job_dir}/pid ${job_dir}/exit`,
				'if command -v setsid >/dev/null 2>&1; then',
				`  setsid sh ${job_dir}/run.sh </dev/null >/dev/null 2>&1 &`,
				'else',
				`  nohup sh ${job_dir}/run.sh </dev/null >/dev/null 2>&1 &`,
				'fi',
				'i=0',
				`while [ ! -s ${job_dir}/pid ] && [ "$i" -lt 100 ]; do`,
				'  sleep 0.05',
				'  i=$((i + 1))',
				'done',
				`cat ${job_dir}/pid`,
			].join('\n'),
			{ env, signal },
		);

		const parsed_pid = Number(launched.stdout.trim());

		if (
			launched.exit_code !== 0 ||
			!Number.isInteger(parsed_pid) ||
			parsed_pid <= 0
		)
			throw new Error(
				`Failed to launch detached sandbox job: ${launched.stderr.trim() || launched.stdout.trim() || `exit ${launched.exit_code}`}`,
			);

		pid = parsed_pid;

		if (sandbox.auto_stop_on_exit) {
			try {
				await sandbox.auto_stop_on_exit(pid, signal);
				auto_stop_armed = true;
			} catch (cause) {
				const done = await sandbox.shell(`[ -f ${job_dir}/exit ]`, {
					signal,
				});

				if (done.exit_code === 0) {
					await sandbox.stop().catch(() => {});
				} else {
					notes.push(
						`Auto-stop on process exit could not be armed (${error_text(cause)}); provider idle timeout still applies.`,
					);
				}
			}
		}
	} catch (cause) {
		if (refs_written)
			await run_git(top, ['update-ref', '--stdin', '-z'], {
				input: `delete ${sandbox_base_ref(sbx_name)}\0\0delete ${sandbox_head_ref(sbx_name)}\0\0`,
			}).catch(() => {});
		await sandbox.destroy().catch(() => {});
		throw cause;
	}

	const job: SandboxJob = {
		id,
		name,
		sandbox_name: sbx_name,
		provider: opened_provider.id,
		workspace: top.cwd,
		prompt,
		...(input.model && { model: input.model }),
		...(input.thinking && { thinking: input.thinking }),
		...(input.max_cost !== undefined && { max_cost: input.max_cost }),
		started_at: new Date().toISOString(),
		status: 'running',
		pid,
	};

	await upsert_job(jobs_store_path(setup.config_dir), job);

	return { job, auto_stop_armed, notes };
}

export async function check_job(
	setup: SandboxSetup,
	id_or_name: string,
	options: Pick<RunnerOptions, 'signal'> = {},
): Promise<JobCheckResult> {
	const store = jobs_store_path(setup.config_dir);
	const workspace = await resolve_workspace(setup);
	const job = await find_job(store, id_or_name, workspace);

	if (!job) throw new Error(`No detached sandbox job ${id_or_name}.`);

	if (job.status !== 'running') return { job };

	const provider = await setup.provider_for(job.provider);

	if (!(await provider.exists(job.sandbox_name))) {
		const updated: SandboxJob = {
			...job,
			status: job.status === 'running' ? 'failed' : job.status,
			finished_at: job.finished_at ?? new Date().toISOString(),
			summary:
				job.summary ?? 'Sandbox no longer exists at the provider.',
		};

		await upsert_job(store, updated);

		return { job: updated };
	}

	const sandbox = await provider.open(
		job.sandbox_name,
		options.signal,
	);

	const { state, exit_code, reply, cost_usd, stderr_tail } =
		await read_job_artifacts(sandbox, options.signal);

	const finished = state !== 'running';

	if (finished) await sandbox.stop().catch(() => {});

	const status =
		state === 'running'
			? 'running'
			: state === 'exited' && exit_code === 0
				? 'done'
				: 'failed';

	const summary =
		(reply ? reply.slice(0, max_summary_chars) : undefined) ??
		(stderr_tail ? stderr_tail.slice(-500) : undefined) ??
		(state === 'lost'
			? 'Job process exited without writing an exit code.'
			: job.summary);

	const updated: SandboxJob = {
		...job,
		status,
		...(finished && {
			finished_at: job.finished_at ?? new Date().toISOString(),
		}),
		...(exit_code !== null && { exit_code }),
		...(cost_usd !== undefined && { cost_usd }),
		...(summary && { summary }),
	};

	await upsert_job(store, updated);

	return { job: updated, reply, stderr_tail };
}

export async function list_jobs(
	setup: SandboxSetup,
	options: Pick<RunnerOptions, 'signal'> = {},
): Promise<JobCheckResult[]> {
	const store = jobs_store_path(setup.config_dir);
	const workspace = await resolve_workspace(setup);
	const jobs = await list_stored_jobs(store, workspace);

	return Promise.all(
		jobs.map(async (job): Promise<JobCheckResult> => {
			if (job.status !== 'running') return { job };

			try {
				return await check_job(setup, job.id, options);
			} catch (cause) {
				return { job, error: error_text(cause) };
			}
		}),
	);
}

export async function collect_job(
	setup: SandboxSetup,
	id_or_name: string,
	options: Pick<RunnerOptions, 'signal'> & {
		keep?: boolean;
		force?: boolean;
	} = {},
): Promise<CollectJobResult> {
	const store = jobs_store_path(setup.config_dir);
	const workspace = await resolve_workspace(setup);
	const job = await find_job(store, id_or_name, workspace);

	if (!job) throw new Error(`No detached sandbox job ${id_or_name}.`);

	if (job.status === 'collected')
		return {
			collected: true,
			job,
			reply: job.summary,
			branch: job.branch,
			message: `Job ${job.id} (${job.name}) was already collected${job.branch ? ` on ${job.branch}` : ''}.`,
		};

	const provider = await setup.provider_for(job.provider);

	if (!(await provider.exists(job.sandbox_name)))
		throw new Error(
			`Sandbox ${job.sandbox_name} for job ${job.id} no longer exists at ${job.provider}.`,
		);

	const sandbox = await provider.open(
		job.sandbox_name,
		options.signal,
	);

	let artifacts = await read_job_artifacts(sandbox, options.signal);

	if (artifacts.state === 'running') {
		if (!options.force)
			return {
				collected: false,
				job,
				reply: artifacts.reply,
				stderr_tail: artifacts.stderr_tail,
				message: `Job ${job.id} (${job.name}) is still running. Wait for it to finish, or pass force: true to stop and collect partial work.`,
			};

		await sandbox.shell(
			`if [ -f ${job_dir}/pid ]; then p=$(cat ${job_dir}/pid); kill -TERM -"$p" "$p" 2>/dev/null || true; sleep 0.2; kill -KILL -"$p" "$p" 2>/dev/null || true; fi`,
			{ signal: options.signal },
		);
		artifacts = await read_job_artifacts(sandbox, options.signal);
	}

	const top = await repository_top(job.workspace, setup.helpers);
	const snapshot = await ref_commit(
		top,
		sandbox_base_ref(job.sandbox_name),
	);

	if (!snapshot)
		throw new Error(
			`Missing base snapshot ref for sandbox ${job.sandbox_name}; cannot pull commits safely.`,
		);

	const head =
		(await ref_commit(top, sandbox_head_ref(job.sandbox_name))) ??
		snapshot;

	const found = await sandbox.shell(
		`git rev-parse --verify ${baseline_ref}`,
		{ signal: options.signal },
	);

	if (found.exit_code !== 0)
		throw new Error(
			`Sandbox ${job.sandbox_name} has no baseline commit: ${found.stderr.trim() || found.stdout.trim()}`,
		);

	const hand_in_refs = {
		head,
		snapshot,
		baseline: found.stdout.trim(),
	};

	let returned: HandBack;
	let delete_error: string | undefined;

	if (options.keep) {
		returned = await hand_back({
			helpers: setup.helpers,
			repo: top.cwd,
			sandbox,
			hand_in: hand_in_refs,
			name: job.name,
			signal: options.signal,
		});
		await sandbox.stop().catch(() => {});
	} else {
		const settled = await return_changes({
			helpers: setup.helpers,
			repo: top.cwd,
			sandbox,
			hand_in: hand_in_refs,
			name: job.name,
			signal: options.signal,
		});

		if (!settled.ok)
			throw new Error(
				`Changes from job ${job.id} (${job.name}) could not be collected, so sandbox ${job.sandbox_name} was kept: ${settled.error}`,
			);

		returned = settled;
		delete_error = settled.delete_error;
	}

	const { branch, commit, changed } = returned;

	const commits = changed
		? Number(
				await run_git(top, [
					'rev-list',
					'--count',
					`${head}..${commit}`,
				]),
			)
		: 0;

	const diffstat = changed
		? (await run_git(top, ['diff', '--stat', head, commit])).trim()
		: '';

	if (!changed)
		await run_git(top, [
			'update-ref',
			'-d',
			`refs/heads/${branch}`,
			commit,
		]);

	if (!options.keep)
		await run_git(top, ['update-ref', '--stdin', '-z'], {
			input: `delete ${sandbox_base_ref(job.sandbox_name)}\0\0delete ${sandbox_head_ref(job.sandbox_name)}\0\0`,
		});

	const summary =
		(artifacts.reply
			? artifacts.reply.slice(0, max_summary_chars)
			: undefined) ??
		(artifacts.stderr_tail
			? artifacts.stderr_tail.slice(-500)
			: undefined) ??
		job.summary;

	const updated: SandboxJob = {
		...job,
		status: 'collected',
		finished_at: job.finished_at ?? new Date().toISOString(),
		...(artifacts.exit_code !== null && {
			exit_code: artifacts.exit_code,
		}),
		...(artifacts.cost_usd !== undefined && {
			cost_usd: artifacts.cost_usd,
		}),
		...(summary && { summary }),
		...(changed && { branch }),
		kept: Boolean(options.keep),
	};

	await upsert_job(store, updated);

	return {
		collected: true,
		job: updated,
		reply: artifacts.reply,
		stderr_tail: artifacts.stderr_tail,
		...(changed && { branch }),
		commits,
		diffstat,
		delete_error,
	};
}
