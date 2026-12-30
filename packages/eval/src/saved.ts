import { has_control } from '@svarness/local';
import { constants, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from 'valibot';
import { results_schema } from './results.ts';

export const project_results = (workspace: string) =>
	join(workspace, '.svarness', 'eval-results');

const saved_results = v.pipe(
	v.string(),
	v.parseJson(),
	results_schema,
);

const timestamp = v.pipe(v.string(), v.isoTimestamp());

async function read_comparison(path: string, max_bytes?: number) {
	await using file = await open(
		path,
		constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
	);

	const stat = await file.stat();

	if (
		!stat.isFile() ||
		(max_bytes !== undefined && stat.size > max_bytes)
	)
		return;

	const bytes = Buffer.alloc(stat.size + 1);
	const { bytesRead: size } = await file.read(bytes);

	if (size !== stat.size) return;

	const parsed = v.safeParse(
		saved_results,
		bytes.toString('utf8', 0, size),
	);

	if (parsed.success) return parsed.output;
}

export const label = (value: string) =>
	value.trim() !== '' && !has_control(value);

export async function* saved_reports(
	dir: string,
	max_bytes?: number,
) {
	if ((await realpath(dir).catch(() => undefined)) !== dir) return;

	for (const entry of await readdir(dir, { withFileTypes: true })) {
		const file = entry.name;

		if (!entry.isFile() || !file.endsWith('.json') || !label(file))
			continue;

		const results = await read_comparison(
			join(dir, file),
			max_bytes,
		).catch(() => undefined);

		if (!results || !v.is(timestamp, results.started_at)) continue;
		const time = Date.parse(results.started_at);

		if (Number.isFinite(time)) yield { file, results, time };
	}
}
