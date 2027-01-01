import type {
	ExtensionJsonObject,
	ExtensionTool,
	ExtensionToolResult,
} from 'svarness';
import * as v from 'valibot';
import { error_text } from '../files.ts';
import type { SandboxSetup } from '../setup/session.ts';
import {
	check_job,
	collect_job,
	list_jobs,
	start_job,
	type CollectJobResult,
	type JobCheckResult,
} from './runner.ts';

const non_empty = v.pipe(v.string(), v.trim(), v.minLength(1));

const run_schema = v.object({
	prompt: non_empty,
	name: v.optional(non_empty),
	provider: v.optional(non_empty),
	model: v.optional(non_empty),
	thinking: v.optional(non_empty),
	max_cost: v.optional(v.pipe(v.number(), v.minValue(0.0001))),
	secrets: v.optional(v.array(non_empty)),
	env_keys: v.optional(v.array(non_empty)),
});

const status_schema = v.object({
	id: v.optional(non_empty),
});

const collect_schema = v.object({
	id: non_empty,
	keep: v.optional(v.boolean()),
	force: v.optional(v.boolean()),
});

function format_cost(cost_usd: number | undefined) {
	if (cost_usd === undefined) return '';

	return `$${cost_usd < 0.01 ? cost_usd.toFixed(4) : cost_usd.toFixed(2)}`;
}

export function format_job_status(result: JobCheckResult) {
	const { job, reply, stderr_tail, error } = result;
	const parts = [
		`${job.id} (${job.name})`,
		job.provider,
		job.status,
		...(job.exit_code !== undefined && job.exit_code !== null
			? [`exit ${job.exit_code}`]
			: []),
		...(job.cost_usd !== undefined
			? [format_cost(job.cost_usd)]
			: []),
		...(job.branch ? [`branch ${job.branch}`] : []),
	];

	const lines = [parts.join(' │ ')];

	if (error) lines.push(`Check error: ${error}`);

	const text = reply ?? job.summary;

	if (text) lines.push(`Reply:\n${text}`);

	if (stderr_tail) lines.push(`Stderr tail:\n${stderr_tail}`);

	return lines.join('\n');
}

export function format_collect_result(result: CollectJobResult) {
	if (!result.collected)
		return result.message ?? `Job ${result.job.id} is still running.`;

	const lines = [
		result.message ??
			`Collected job ${result.job.id} (${result.job.name}) from ${result.job.provider}.`,
	];

	if (result.branch)
		lines.push(
			`Branch: ${result.branch} (${result.commits ?? 0} commit${result.commits === 1 ? '' : 's'})`,
		);
	else lines.push('No file changes were produced.');

	if (result.diffstat) lines.push(result.diffstat);

	if (result.job.cost_usd !== undefined)
		lines.push(`Cost: ${format_cost(result.job.cost_usd)}`);

	if (result.job.kept)
		lines.push(
			`Sandbox ${result.job.sandbox_name} was stopped and kept.`,
		);
	else if (result.delete_error)
		lines.push(
			`Sandbox ${result.job.sandbox_name} could not be deleted: ${result.delete_error}. Run /sandbox clean to retry.`,
		);
	else lines.push(`Sandbox ${result.job.sandbox_name} was deleted.`);

	if (result.reply) lines.push(`\nReply:\n${result.reply}`);

	if (result.stderr_tail && result.job.exit_code)
		lines.push(`\nStderr tail:\n${result.stderr_tail}`);

	return lines.join('\n');
}

function checked_tool<S extends v.GenericSchema<unknown, object>>(
	name: string,
	description: string,
	parameters: ExtensionJsonObject,
	schema: S,
	run: (
		args: v.InferOutput<S>,
		signal: AbortSignal,
	) => Promise<string>,
): ExtensionTool {
	return {
		name,
		inherit: false,
		description,
		parameters: {
			type: 'object',
			additionalProperties: false,
			...parameters,
		},
		async run(args, signal): Promise<ExtensionToolResult> {
			const parsed = v.safeParse(schema, args);

			if (!parsed.success)
				return {
					text: `Invalid ${name} arguments: ${v.summarize(parsed.issues)}`,
					is_error: true,
				};

			try {
				return { text: await run(parsed.output, signal) };
			} catch (cause) {
				return { text: error_text(cause), is_error: true };
			}
		},
	};
}

export function sandbox_job_tools(
	setup: SandboxSetup,
	host_env?: Readonly<Record<string, string | undefined>>,
): ExtensionTool[] {
	return [
		checked_tool(
			'sandbox_run',
			'Launch an untethered autonomous svarness job in a remote sandbox. Returns immediately with the job ID so you can keep working locally. Use sandbox_status to check progress and sandbox_collect to pull commits onto agents/<name> when done.',
			{
				properties: {
					prompt: {
						type: 'string',
						description:
							'Self-contained instructions for the autonomous sandbox run.',
					},
					name: {
						type: 'string',
						description:
							'Short unique name for the job and returned branch (agents/<name>). Optional.',
					},
					provider: {
						type: 'string',
						description:
							'Sandbox provider ID (e.g. daytona, docker-cloud). Defaults to the first ready provider.',
					},
					model: {
						type: 'string',
						description: 'Optional provider/model override.',
					},
					thinking: {
						type: 'string',
						description: 'Optional thinking level.',
					},
					max_cost: {
						type: 'number',
						description:
							'Optional USD cost budget passed via --max-cost.',
					},
					secrets: {
						type: 'array',
						items: { type: 'string' },
						description:
							'Provider project secret names to attach (e.g. Daytona proxy-injected secrets).',
					},
					env_keys: {
						type: 'array',
						items: { type: 'string' },
						description:
							'Environment variable names to forward into the sandbox job (e.g. ["FIREWORKS_API_KEY"]). Resolves from /sandbox secret <NAME> first, then host env. Never stored in sandbox-jobs.json.',
					},
				},
				required: ['prompt'],
			},
			run_schema,
			async (args, signal) => {
				const { job, auto_stop_armed, notes } = await start_job(
					setup,
					args,
					{ signal, host_env },
				);

				const lines = [
					`Started detached sandbox job ${job.id} (${job.name}) on ${job.provider} — status: ${job.status}.`,
					`Use sandbox_status(id: "${job.id}") to check progress and sandbox_collect(id: "${job.id}") to pull agents/${job.name} when finished.`,
				];

				if (auto_stop_armed)
					lines.push(
						'Auto-stop on process exit is armed on the sandbox.',
					);

				for (const note of notes) lines.push(note);

				return lines.join('\n');
			},
		),
		checked_tool(
			'sandbox_status',
			'Check the status, cost/reply summary, and stderr tail of one or all detached sandbox jobs for this workspace. Stops finished sandboxes automatically.',
			{
				properties: {
					id: {
						type: 'string',
						description:
							'Job ID or name. Omit to list and refresh all detached jobs for this workspace.',
					},
				},
			},
			status_schema,
			async ({ id }, signal) => {
				if (id)
					return format_job_status(
						await check_job(setup, id, { signal }),
					);

				const results = await list_jobs(setup, { signal });

				if (!results.length)
					return 'No detached sandbox jobs for this workspace.';

				return results.map(format_job_status).join('\n\n');
			},
		),
		checked_tool(
			'sandbox_collect',
			'Collect the final reply and pull the agents/<name> branch from a finished detached sandbox job, then destroy the sandbox (or stop it if keep is true).',
			{
				properties: {
					id: {
						type: 'string',
						description: 'Job ID or name to collect.',
					},
					keep: {
						type: 'boolean',
						description:
							'Keep the sandbox stopped instead of deleting it after collecting.',
					},
					force: {
						type: 'boolean',
						description:
							'Stop a still-running job and collect partial work.',
					},
				},
				required: ['id'],
			},
			collect_schema,
			async ({ id, keep, force }, signal) =>
				format_collect_result(
					await collect_job(setup, id, { signal, keep, force }),
				),
		),
	];
}
