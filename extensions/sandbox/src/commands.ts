import type {
	CommandReport,
	ExtensionContext,
	ReportRow,
	ReportSection,
} from 'svarness';
import { clean_sandboxes } from './clean.ts';
import { error_text } from './files.ts';
import { collect_job, list_jobs } from './jobs/runner.ts';
import { format_collect_result } from './jobs/tools.ts';
import { image_report } from './probe/report.ts';
import { image_text, network_text } from './setup/describe.ts';
import { env_var_name } from './setup/keys.ts';
import type { SandboxSetup } from './setup/session.ts';

export const sandbox_command_info = {
	name: 'sandbox',
	description:
		'Sandbox providers and detached jobs: key, secret, forget, clean, probe, jobs, collect, status',
	takes_args: true,
} as const;

const sandbox_usage =
	'/sandbox • /sandbox key [provider] • /sandbox forget <provider> • /sandbox secret [NAME | forget <NAME>] • /sandbox clean • /sandbox probe • /sandbox jobs • /sandbox collect <id>';

const secret_usage = 'Usage: /sandbox secret [NAME | forget <NAME>]';

function sandbox_status(setup: SandboxSetup): CommandReport {
	const plan = setup.plan();
	const keys = setup.keys();

	const lines: ReportRow[] = setup.providers.map((entry) => {
		const ready = plan?.ready.find((r) => r.entry.id === entry.id);

		const skipped = plan?.skipped.find(
			(s) => s.entry.id === entry.id,
		);

		let state: string;

		if (ready) {
			const image = image_text(ready);

			state = `ready │ network: ${network_text(ready.options.network)}${image ? ` │ ${image}` : ''}`;
		} else if (skipped) state = skipped.reason;
		else if (!entry.key)
			state = `add ${entry.id} to Sandbox providers (F2)`;
		else state = keys[entry.id] ? 'key stored' : 'no key';

		return {
			label: `${entry.label} (${entry.id})`,
			value: state,
			tone: ready ? 'success' : skipped ? 'warning' : 'muted',
		};
	});

	const ignored = plan?.unknown.length
		? [
				`Not a sandbox provider, so ignored in Sandbox providers (F2): ${plan.unknown.join(', ')}. Providers: ${setup.providers.map((entry) => entry.id).join(', ')}.`,
			]
		: [];

	const images = image_report(
		setup.settings()?.images ?? {},
		setup.probes.results,
	);

	const sections: ReportSection[] = [{ rows: lines }];

	if (ignored.length)
		sections.push({
			rows: ignored.map((label) => ({ label, tone: 'warning' })),
		});

	if (images.length)
		sections.push({
			title: setup.probes.running ? 'Images (probing now)' : 'Images',
			rows: images.map((label) => ({ label })),
		});

	const job_secrets = setup.job_secret_names();

	if (job_secrets.length)
		sections.push({
			title: 'Job secrets',
			rows: job_secrets.map((name) => ({
				label: name,
				value: 'saved',
				tone: 'success',
			})),
		});
	sections.push({
		text: 'Keys and job secrets are stored in the extension secrets file.',
	});

	return {
		title: 'Sandboxes',
		summary: 'Providers for agents',
		sections,
		actions: [
			{
				command: 'F2 → Sandbox',
				description: 'Configure providers and images',
			},
			{
				command: '/sandbox key [provider]',
				description: 'Store a key',
			},
			{
				command: '/sandbox forget <provider>',
				description: 'Remove a key',
			},
			{
				command: '/sandbox secret [NAME]',
				description: 'List or save a detached job secret',
			},
			{
				command: '/sandbox clean',
				description: 'Find unused sandboxes',
			},
			{
				command: '/sandbox probe',
				description: 'Check configured images',
			},
			{
				command: '/sandbox jobs',
				description: 'List detached sandbox jobs',
			},
			{
				command: '/sandbox collect <id>',
				description: 'Collect a finished job',
			},
		],
	};
}

async function jobs_report(
	setup: SandboxSetup,
	signal: AbortSignal,
): Promise<CommandReport | string> {
	const results = await list_jobs(setup, { signal });

	if (!results.length)
		return 'No detached sandbox jobs for this workspace.';

	const rows: ReportRow[] = results.map(({ job, error }) => {
		const details = [
			job.provider,
			job.status,
			...(job.exit_code !== undefined && job.exit_code !== null
				? [`exit ${job.exit_code}`]
				: []),
			...(job.cost_usd !== undefined
				? [
						`$${job.cost_usd < 0.01 ? job.cost_usd.toFixed(4) : job.cost_usd.toFixed(2)}`,
					]
				: []),
			...(job.branch ? [job.branch] : []),
			...(error ? [`error: ${error}`] : []),
		];

		return {
			label: `${job.id} (${job.name})`,
			value: details.join(' │ '),
			tone:
				job.status === 'done' || job.status === 'collected'
					? 'success'
					: job.status === 'failed' || error
						? 'warning'
						: 'muted',
		};
	});

	return {
		title: 'Sandbox jobs',
		summary: `${results.length} detached job${results.length === 1 ? '' : 's'}`,
		sections: [{ rows }],
		actions: [
			{
				command: '/sandbox collect <id>',
				description: 'Pull branch and clean up a finished job',
			},
		],
	};
}

async function collect_command(
	setup: SandboxSetup,
	tokens: readonly string[],
	signal: AbortSignal,
) {
	let id: string | undefined;
	let keep = false;
	let force = false;

	for (const token of tokens) {
		if (token === '--keep') keep = true;
		else if (token === '--force') force = true;
		else if (token.startsWith('-'))
			throw new Error(
				'Usage: /sandbox collect <id> [--keep] [--force]',
			);
		else if (!id) id = token;
		else
			throw new Error(
				'Usage: /sandbox collect <id> [--keep] [--force]',
			);
	}

	if (!id)
		throw new Error(
			'Usage: /sandbox collect <id> [--keep] [--force]',
		);

	return format_collect_result(
		await collect_job(setup, id, { signal, keep, force }),
	);
}

function probe_now(setup: SandboxSetup) {
	const settings = setup.settings();

	if (!Object.keys(settings?.images ?? {}).length)
		throw new Error(
			'No images to probe: list them in Sandbox images (F2, Sandbox).',
		);
	setup.probes.run(true).catch(() => undefined);

	return 'Probing the listed images in the background. /sandbox shows what each has.';
}

async function enter_key(
	setup: SandboxSetup,
	given: string,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const entries = setup.keyed_entries();
	let id: string | undefined = given;

	if (!id) {
		const stored = setup.keys();
		id = await panel({
			kind: 'pick',
			title: 'Sandbox key: choose a provider',
			options: entries.map((e) => ({
				id: e.id,
				label: e.label,
				description: `${stored[e.id] ? 'key stored │ ' : ''}${e.needs}`,
			})),
		});

		if (!id || signal.aborted) return;
	}

	const provider = entries.find((e) => e.id === id);

	if (!provider)
		throw new Error(
			`No sandbox provider ${id}. Providers: ${entries.map((e) => e.id).join(', ')}.`,
		);

	let error: string | undefined;

	while (!signal.aborted) {
		const key = await panel({
			kind: 'secret',
			title: `Sandbox key › ${provider.label}`,
			text: provider.key?.format,
			detail: `Stored in the extension secrets file (owner-only). It goes only to ${provider.label}'s API, never into a sandbox or the conversation, and is not shown again.`,
			footer: 'Enter save   Esc cancel',
			placeholder: 'paste or type',
			error,
		});

		if (key === undefined || signal.aborted)
			return 'Sandbox key not saved.';

		try {
			const label = await setup.save(provider.id, key.trim());

			return `Saved the ${label} key in the extension secrets file. /sandbox shows what agents may use.`;
		} catch (cause) {
			error = error_text(cause);
		}
	}
}

async function enter_job_secret(
	setup: SandboxSetup,
	name: string,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	if (!env_var_name.test(name))
		throw new Error(
			`Invalid secret name "${name}". Use an environment variable name (e.g. FIREWORKS_API_KEY). ${secret_usage}`,
		);

	let error: string | undefined;

	while (!signal.aborted) {
		const value = await panel({
			kind: 'secret',
			title: `Sandbox job secret › ${name}`,
			text: `Value for ${name} in detached sandbox jobs`,
			detail:
				'Stored in the extension secrets file (owner-only) and forwarded only when named in sandbox_run env_keys. Never written to sandbox-jobs.json or shown again.',
			footer: 'Enter save   Esc cancel',
			placeholder: 'paste or type',
			error,
		});

		if (value === undefined || signal.aborted)
			return `Sandbox job secret ${name} not saved.`;

		try {
			await setup.save_job_secret(name, value.trim());

			return `Saved job secret ${name} in the extension secrets file. Forward it in detached jobs with env_keys: ["${name}"].`;
		} catch (cause) {
			error = error_text(cause);
		}
	}
}

function secret_command(
	setup: SandboxSetup,
	tokens: readonly string[],
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
): CommandReport | string | Promise<string | undefined> {
	if (!tokens.length) {
		const names = setup.job_secret_names();

		if (!names.length)
			return 'No job secrets saved. Save one with /sandbox secret <NAME> (for example: /sandbox secret FIREWORKS_API_KEY).';

		return {
			title: 'Sandbox job secrets',
			summary: `${names.length} saved job secret${names.length === 1 ? '' : 's'}`,
			sections: [
				{
					rows: names.map((name) => ({
						label: name,
						value: 'saved',
						tone: 'success',
					})),
				},
				{
					text: 'Values are stored in the extension secrets file and forwarded when named in sandbox_run env_keys.',
				},
			],
			actions: [
				{
					command: '/sandbox secret <NAME>',
					description: 'Save or update a job secret',
				},
				{
					command: '/sandbox secret forget <NAME>',
					description: 'Remove a job secret',
				},
			],
		};
	}

	if (tokens.length === 1) {
		const [name] = tokens;

		if (name === 'forget' || name === 'set')
			throw new Error(secret_usage);

		return enter_job_secret(setup, name, panel, signal);
	}

	if (tokens.length === 2) {
		const [sub, name] = tokens;

		if (sub === 'set')
			return enter_job_secret(setup, name, panel, signal);

		if (sub === 'forget') {
			if (!env_var_name.test(name))
				throw new Error(
					`Invalid secret name "${name}". Use an environment variable name (e.g. FIREWORKS_API_KEY). ${secret_usage}`,
				);

			return setup
				.forget_job_secret(name)
				.then((removed) =>
					removed
						? `Removed job secret ${name} from the extension secrets file.`
						: `No job secret ${name} was saved.`,
				);
		}
	}

	throw new Error(secret_usage);
}

export function sandbox_command(
	args: string,
	setup: SandboxSetup,
	panel: ExtensionContext['ui']['panel'],
	signal: AbortSignal,
) {
	const tokens = args.trim().split(/\s+/).filter(Boolean);
	const [action = '', id = ''] = tokens;

	switch (action) {
		case '':
		case 'status':
			return sandbox_status(setup);
		case 'key':
			return enter_key(setup, id, panel, signal);
		case 'forget':
			if (!id) throw new Error('Usage: /sandbox forget <provider>');

			return setup
				.forget(id)
				.then((removed) =>
					removed
						? `Removed the stored ${id} key from the extension secrets file.`
						: `No ${id} key was stored.`,
				);
		case 'secret':
			return secret_command(setup, tokens.slice(1), panel, signal);
		case 'clean':
			return clean_sandboxes(setup, panel, signal);
		case 'probe':
			return probe_now(setup);
		case 'jobs':
			return jobs_report(setup, signal);
		case 'collect':
			return collect_command(setup, tokens.slice(1), signal);
		default:
			throw new Error(`Usage: ${sandbox_usage}`);
	}
}
