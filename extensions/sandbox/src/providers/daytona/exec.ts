import type * as v from 'valibot';
import type { ShellOptions, ShellResult } from '../../contracts.ts';
import {
	DaytonaError,
	daytona_exit_result_schema,
	daytona_logs_schema,
	daytona_process_schema,
	strict_uri_encode,
	type DaytonaRequestOptions,
} from './api.ts';

const max_output_bytes = 16 * 1024 * 1024;

const process_wait_round_ms = 30_000;
const reply_slack_ms = 10_000;

const timed_out_log_page_limit = 8;
const max_log_pages = 4096;

export type ToolboxRequestOptions = Omit<
	DaytonaRequestOptions,
	'base' | 'bearer'
>;

export type Toolbox = {
	readonly base: string;
	request<Schema extends v.GenericSchema>(
		method: string,
		path: string,
		schema: Schema,
		options?: ToolboxRequestOptions,
	): Promise<v.InferOutput<Schema>>;
	bytes(
		method: string,
		path: string,
		options?: ToolboxRequestOptions,
	): Promise<Uint8Array>;
};

type StreamBuffer = {
	chunks: string[];
	bytes: number;
	cut: boolean;
};

function append_capped(stream: StreamBuffer, chunk: string) {
	if (!chunk || stream.cut) return;

	const chunk_bytes = Buffer.byteLength(chunk, 'utf8');

	if (stream.bytes + chunk_bytes <= max_output_bytes) {
		stream.chunks.push(chunk);
		stream.bytes += chunk_bytes;

		return;
	}

	const remaining = max_output_bytes - stream.bytes;

	if (remaining > 0) {
		const sliced = Buffer.from(chunk, 'utf8')
			.subarray(0, remaining)
			.toString('utf8')
			.replace(/\uFFFD+$/, '');

		if (sliced) stream.chunks.push(sliced);
	}

	stream.bytes = max_output_bytes;
	stream.cut = true;
}

const is_timeout_error = (cause: unknown) =>
	cause instanceof DaytonaError &&
	(cause.status === 408 ||
		cause.code === 'PROCESS_EXECUTION_TIMEOUT');

function combine_signals(
	signal: AbortSignal | undefined,
	deadline: AbortSignal,
) {
	return signal ? AbortSignal.any([signal, deadline]) : deadline;
}

function hold_ms_for(remaining_ms: number | undefined) {
	return remaining_ms === undefined
		? process_wait_round_ms
		: Math.min(
				Math.max(Math.ceil(remaining_ms), 1),
				process_wait_round_ms,
			);
}

type LogPage = v.InferOutput<typeof daytona_logs_schema>;

async function collect_logs(
	toolbox: Toolbox,
	process_id: string,
	inline: LogPage | null | undefined,
	settled_inline: boolean,
	timed_out: boolean,
	signal: AbortSignal | undefined,
) {
	const stdout: StreamBuffer = { chunks: [], bytes: 0, cut: false };
	const stderr: StreamBuffer = { chunks: [], bytes: 0, cut: false };

	const ingest = (page: LogPage) => {
		for (const frame of page.frames) {
			if (frame.channel === 'stderr')
				append_capped(stderr, frame.data);
			else if (frame.channel === 'stdout' || frame.channel === 'pty')
				append_capped(stdout, frame.data);
		}
	};

	let cursor: string | undefined;
	let need_pages = true;

	if (inline) {
		ingest(inline);

		if (settled_inline && inline.eof) need_pages = false;
		else cursor = inline.nextCursor || undefined;
	}

	if (need_pages && !(stdout.cut && stderr.cut)) {
		const path = `/processes/${strict_uri_encode(process_id)}/logs`;
		const page_limit = timed_out
			? timed_out_log_page_limit
			: max_log_pages;
		const seen = new Set<string>();

		for (let pages = 0; pages < page_limit; pages++) {
			signal?.throwIfAborted();

			const page = await toolbox.request(
				'GET',
				path,
				daytona_logs_schema,
				{
					query: { encoding: 'text', cursor },
					signal,
				},
			);

			ingest(page);

			if (cursor !== undefined) seen.add(cursor);

			if (
				page.eof ||
				!page.nextCursor ||
				page.frames.length === 0 ||
				seen.has(page.nextCursor) ||
				(stdout.cut && stderr.cut)
			)
				break;

			cursor = page.nextCursor;
		}
	}

	const cut = stdout.cut || stderr.cut;

	return {
		stdout: stdout.chunks.join(''),
		stderr:
			stderr.chunks.join('') +
			(cut ? `\n[output cut at ${max_output_bytes} bytes]` : ''),
	};
}

export async function daytona_exec(
	toolbox: Toolbox,
	cwd: string | undefined,
	command: string,
	{ signal, timeout_ms, on_output, env }: ShellOptions = {},
): Promise<ShellResult> {
	signal?.throwIfAborted();

	const deadline_at =
		timeout_ms === undefined ? undefined : Date.now() + timeout_ms;

	const first_hold = hold_ms_for(timeout_ms);
	const first_round_deadline = AbortSignal.timeout(
		first_hold + reply_slack_ms,
	);

	const body: Record<string, unknown> = {
		kind: 'exec',
		shellCommand: command,
		stdin: 'closed',
		keepLogs: 'on_exit_ttl',
	};

	if (cwd) body.cwd = cwd;

	const env_entries = env ? Object.entries(env) : [];

	if (env_entries.length) body.env = Object.fromEntries(env_entries);

	if (timeout_ms !== undefined)
		body.timeoutMs = Math.max(1, Math.ceil(timeout_ms));

	const redact = env_entries
		.map(([, value]) => value)
		.filter(Boolean);
	let started: v.InferOutput<typeof daytona_process_schema>;

	try {
		started = await toolbox.request(
			'POST',
			'/processes',
			daytona_process_schema,
			{
				query: { waitMs: String(first_hold), logs: 'text' },
				signal: combine_signals(signal, first_round_deadline),
				no_idle_timeout: true,
				body,
				...(redact.length && { redact }),
			},
		);
	} catch (cause) {
		if (signal?.aborted) throw cause;

		if (
			is_timeout_error(cause) ||
			(timeout_ms !== undefined && first_round_deadline.aborted)
		)
			return {
				stdout: '',
				stderr: '',
				exit_code: null,
				timed_out: true,
			};

		throw cause;
	}

	let state = started.state;
	let reason = started.reason ?? undefined;
	let exit_code: number | null = started.exitCode ?? null;
	let timed_out = false;
	const process_path = `/processes/${strict_uri_encode(started.id)}`;

	while (state !== 'terminal') {
		signal?.throwIfAborted();

		const remaining =
			deadline_at === undefined
				? undefined
				: deadline_at - Date.now();

		if (remaining !== undefined && remaining <= 0) {
			timed_out = true;
			break;
		}

		const wait_hold = hold_ms_for(remaining);
		const round_deadline = AbortSignal.timeout(
			wait_hold + reply_slack_ms,
		);

		let waited: v.InferOutput<typeof daytona_exit_result_schema>;

		try {
			waited = await toolbox.request(
				'GET',
				`${process_path}/wait`,
				daytona_exit_result_schema,
				{
					query: { timeoutMs: String(wait_hold) },
					signal: combine_signals(signal, round_deadline),
					no_idle_timeout: true,
				},
			);
		} catch (cause) {
			if (signal?.aborted) throw cause;

			if (
				is_timeout_error(cause) ||
				(deadline_at !== undefined &&
					(round_deadline.aborted || Date.now() >= deadline_at))
			) {
				timed_out = true;
				break;
			}

			throw cause;
		}

		if (waited.reason !== 'timed_out') {
			state = 'terminal';
			reason = waited.reason ?? undefined;
			exit_code = waited.exitCode ?? null;
			break;
		}

		const record = await toolbox.request(
			'GET',
			process_path,
			daytona_process_schema,
			{ signal },
		);

		state = record.state;

		if (state === 'terminal') {
			reason = record.reason ?? undefined;
			exit_code = record.exitCode ?? null;
			break;
		}

		if (deadline_at !== undefined && Date.now() >= deadline_at) {
			timed_out = true;
			break;
		}
	}

	const is_timed_out = timed_out || reason === 'timed_out';

	const { stdout, stderr } = await collect_logs(
		toolbox,
		started.id,
		started.logs,
		started.state === 'terminal',
		is_timed_out,
		signal,
	);

	if (stdout || stderr) on_output?.(stdout + stderr);

	if (is_timed_out)
		return {
			stdout,
			stderr,
			exit_code: null,
			timed_out: true,
		};

	return {
		stdout,
		stderr,
		exit_code: exit_code ?? (reason === 'exited' ? 0 : null),
		timed_out: false,
	};
}
