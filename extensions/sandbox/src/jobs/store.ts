import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as v from 'valibot';

export const job_status_schema = v.picklist([
	'running',
	'done',
	'failed',
	'collected',
]);

export type SandboxJobStatus = v.InferOutput<
	typeof job_status_schema
>;

const sandbox_job_schema = v.object({
	id: v.string(),
	name: v.string(),
	sandbox_name: v.string(),
	provider: v.string(),
	workspace: v.string(),
	prompt: v.string(),
	model: v.optional(v.string()),
	thinking: v.optional(v.string()),
	max_cost: v.optional(v.number()),
	started_at: v.string(),
	finished_at: v.optional(v.string()),
	status: job_status_schema,
	pid: v.optional(v.number()),
	exit_code: v.optional(v.nullable(v.number())),
	cost_usd: v.optional(v.number()),
	summary: v.optional(v.string()),
	branch: v.optional(v.string()),
	kept: v.optional(v.boolean()),
});

export type SandboxJob = v.InferOutput<typeof sandbox_job_schema>;

const jobs_file_schema = v.array(sandbox_job_schema);

export const jobs_store_path = (config_dir: string) =>
	join(config_dir, 'sandbox-jobs.json');

export async function load_jobs(path: string): Promise<SandboxJob[]> {
	let text: string;

	try {
		text = await readFile(path, 'utf8');
	} catch (cause) {
		if ((cause as NodeJS.ErrnoException)?.code === 'ENOENT')
			return [];
		throw cause;
	}

	try {
		const parsed = v.safeParse(jobs_file_schema, JSON.parse(text));

		return parsed.success ? parsed.output : [];
	} catch {
		return [];
	}
}

const write_queues = new Map<string, Promise<unknown>>();

function serialize<T>(
	path: string,
	work: () => Promise<T>,
): Promise<T> {
	const previous = write_queues.get(path) ?? Promise.resolve();
	const next = previous.then(work, work);
	const settled = next.then(
		() => undefined,
		() => undefined,
	);

	write_queues.set(path, settled);
	void settled.finally(() => {
		if (write_queues.get(path) === settled) write_queues.delete(path);
	});

	return next;
}

export async function save_jobs(
	path: string,
	jobs: readonly SandboxJob[],
): Promise<void> {
	// Parse through schema so unknown/sensitive fields are never persisted.
	const clean = v.parse(jobs_file_schema, jobs);
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

	await writeFile(tmp, `${JSON.stringify(clean, null, 2)}\n`, {
		mode: 0o600,
	});
	await rename(tmp, path);
}

export function upsert_job(
	path: string,
	job: SandboxJob,
): Promise<SandboxJob> {
	return serialize(path, async () => {
		const jobs = await load_jobs(path);
		const index = jobs.findIndex(
			(existing) => existing.id === job.id,
		);

		if (index >= 0) jobs[index] = job;
		else jobs.push(job);

		await save_jobs(path, jobs);

		return job;
	});
}

export async function find_job(
	path: string,
	id_or_name: string,
	workspace?: string,
): Promise<SandboxJob | undefined> {
	const jobs = await load_jobs(path);
	const by_id = jobs.find((job) => job.id === id_or_name);

	if (by_id) return by_id;

	const matches = jobs.filter(
		(job) =>
			job.name === id_or_name &&
			(!workspace || job.workspace === workspace),
	);

	return matches.at(-1);
}

export async function list_stored_jobs(
	path: string,
	workspace?: string,
): Promise<SandboxJob[]> {
	const jobs = await load_jobs(path);

	return jobs
		.filter((job) => !workspace || job.workspace === workspace)
		.reverse();
}
