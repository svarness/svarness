import {
	format_error,
	Sandbox,
	type Failure,
	type Metrics,
	type Store,
	type Tool,
	type Writes,
} from '@svarness/codemode';
import { ToolFailure } from '@svarness/core';
import {
	max_output_chars,
	max_script_chars,
	max_view_data_bytes,
	workspace_page,
	type ExtraTool,
	type JsonObject,
	type ScriptMetrics,
	type SelectTool,
	type WorkspaceTools,
} from '@svarness/domain';

type ScriptTrace = Parameters<WorkspaceTools['codemode']>[3];

/** What a caller keeps between scripts. Nothing is stored in this module. */
export type CodemodeEnvironment = {
	select_tool?: SelectTool;
	store?: Store;
	commit?(writes: Writes): void;
	metrics?(metrics: Metrics): void;
};

const max_workers = 2;
const idle_ms = 10_000;
const max_view_calls = 16;
const max_view_ms = 2_000;

const script_bytes = 256 * 1024 * 1024;
const view_bytes = 16 * 1024 * 1024;

const worker_wait_ms = 60_000;

let active = 0;
const waiting: (() => void)[] = [];

function admit_scripts() {
	while (waiting.length && active < max_workers) {
		active++;
		waiting.shift()!();
	}
}

function release_worker() {
	active--;
	admit_scripts();
}

// As in Pi: agents share the workers, and scripts wait their turn. The wait
// ends in case every worker is held by a script that waits on another one.
function reserve_worker(signal: AbortSignal) {
	return new Promise<void>((resolve, reject) => {
		const settle = (done: () => void) => () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', stop);
			const at = waiting.indexOf(grant);

			if (at >= 0) waiting.splice(at, 1);
			done();
		};

		const grant = settle(resolve);
		const stop = settle(() => reject(signal.reason));

		const timer = setTimeout(
			settle(() =>
				reject(
					new ToolFailure(
						`No codemode worker became free within ${worker_wait_ms / 1000} seconds. Other scripts hold all ${max_workers}. Try again after they finish.`,
					),
				),
			),
			worker_wait_ms,
		);

		signal.addEventListener('abort', stop, { once: true });
		waiting.push(grant);
		admit_scripts();
	});
}

let pool: Sandbox | undefined;

// Every script shares one pool, so a warm worker serves the next script. The
// sandbox builds a fresh VM per run and applies that run's memory cap, so views
// and scripts can share it. Idle workers retire after `idle_ms`, and the sandbox
// unrefs that timer, so a warm pool never holds the process open.
//
// Admission above keeps this pool's queue empty: at most `max_workers` scripts
// hold it, and `execute` frees the worker before it returns.
function sandbox() {
	pool ??= new Sandbox({ maxWorkers: max_workers, idleMs: idle_ms });

	return pool;
}

export function bounded_output(value: string) {
	const marker = '\n[output truncated]';

	return value.length <= max_output_chars
		? value
		: value.slice(0, max_output_chars - marker.length) + marker;
}

const is_object = (value: unknown): value is JsonObject =>
	!!value && typeof value === 'object' && !Array.isArray(value);

// The script sees an image placeholder in the text, because the image itself
// reaches the caller with the script's own result.
function result_text(result: {
	text: string;
	images?: readonly { mime: string }[];
}) {
	return [
		result.text,
		...(result.images ?? []).map(
			(image) =>
				`[image ${image.mime}: shown with the script's result]`,
		),
	]
		.filter(Boolean)
		.join('\n');
}

function script_tool(tool: ExtraTool): Tool {
	return {
		name: tool.name,
		description: tool.description,
		inputSchema: tool.parameters,
		script_path: tool.script_path,
		group: tool.group?.name ?? tool.script_path?.split('.')[0],
		outputSchema: tool.outputSchema,
		async execute(args, context) {
			if (args !== undefined && !is_object(args))
				throw new ToolFailure(
					`Pass one object of arguments to tools.${tool.script_path ?? `extensions.${tool.name}`}.`,
				);

			const result = await tool.run(args ?? {}, context.signal);

			if (result.is_error) throw new ToolFailure(result_text(result));

			return result.data !== undefined
				? result.data
				: result_text(result);
		},
	};
}

// The sandbox measures its own run; the trace keeps the same numbers in the
// domain's shape so they can reach a tool record without the codemode package.
function script_metrics(metrics: Metrics): ScriptMetrics {
	return {
		queueMs: metrics.queueMs,
		startupMs: metrics.startupMs,
		elapsedMs: metrics.elapsedMs,
		toolMs: metrics.toolMs,
		calls: metrics.calls,
		failures: metrics.failures,
		inputBytes: metrics.inputBytes,
		outputBytes: metrics.outputBytes,
		reused: metrics.reused,
	};
}

function traced_tool(
	tool: Tool,
	trace: NonNullable<ScriptTrace>,
): Tool {
	return {
		...tool,
		async execute(args, context) {
			let finish: ReturnType<typeof trace>;

			try {
				if (!context.signal.aborted) finish = trace(tool.name);
			} catch {
				return tool.execute(args, context);
			}

			let failed = true;

			try {
				const value = await tool.execute(args, context);
				failed = false;

				return value;
			} finally {
				try {
					if (!context.signal.aborted) finish?.(failed);
				} catch {}
			}
		},
	};
}

function read_tools(
	files: Pick<WorkspaceTools, 'read' | 'list'>,
	quota?: AbortController,
) {
	let calls = 0;

	return (['read', 'list'] as const).map((name): Tool => ({
		name,
		script_path: `workspace.${name}`,
		execute: (args, context) => {
			if (quota && ++calls > max_view_calls) {
				quota.abort(
					new ToolFailure(
						`View exceeded ${max_view_calls} file calls.`,
					),
				);
				quota.signal.throwIfAborted();
			}

			const input = args === undefined && name === 'list' ? {} : args;
			const page = is_object(input) && workspace_page(name, input);

			if (!page)
				throw new ToolFailure(
					"Use tools.workspace.read({path:'README.md'}) or tools.workspace.list({path:'.'}) with positive integer paging fields.",
				);
			const { path, ...options } = page;

			return files[name](path, context.signal, options);
		},
	}));
}

type Limits = {
	selectTool?: SelectTool;
	timeoutMs: number;
	memoryLimitBytes: number;
	store?: Store;
};

type Run =
	| {
			ok: true;
			output: string[];
			value: unknown;
			metrics: Metrics;
			writes: Writes;
	  }
	| { ok: false; failure: Failure; metrics: Metrics };

async function execute(
	code: string,
	signal: AbortSignal,
	tools: readonly Tool[],
	limits: Limits = {
		timeoutMs: Infinity,
		memoryLimitBytes: script_bytes,
	},
): Promise<Run> {
	signal.throwIfAborted();

	await reserve_worker(signal);

	try {
		const result = await sandbox().execute(code, {
			...limits,
			tools,
			signal,
		});

		if (!result.ok)
			return {
				ok: false,
				failure: result.error,
				metrics: result.metrics,
			};

		return {
			ok: true,
			output: result.output.map((item) =>
				item.type === 'text' ? item.text : '[image output omitted]',
			),
			value: result.value,
			metrics: result.metrics,
			writes: result.storeWrites,
		};
	} finally {
		release_worker();
	}
}

// Metrics are diagnostics: a broken sink must not fail a script that ran.
function send_metrics<T>(
	sink: ((metrics: T) => void) | undefined,
	metrics: T,
) {
	try {
		sink?.(metrics);
	} catch {}
}

export async function run_codemode(
	files: Pick<WorkspaceTools, 'read' | 'list'>,
	code: string,
	signal: AbortSignal,
	extra: readonly ExtraTool[] = [],
	trace?: ScriptTrace,
	env: CodemodeEnvironment = {},
) {
	// The model supplies dispatched read/list calls; standalone runs use the bound files.
	const tools = [
		...read_tools(files).filter(
			({ name }) => !extra.some((tool) => tool.name === name),
		),
		...extra.map(script_tool),
	];

	const run = await execute(
		code,
		signal,
		trace ? tools.map((tool) => traced_tool(tool, trace)) : tools,
		{
			timeoutMs: Infinity,
			memoryLimitBytes: script_bytes,
			store: env.store,
			selectTool: env.select_tool,
		},
	);

	// Metrics are diagnostics: a broken sink must not fail a script that ran.
	send_metrics(
		(metrics: Metrics) => env.metrics?.(metrics),
		run.metrics,
	);
	send_metrics(
		(metrics: ScriptMetrics) => trace?.metrics?.(metrics),
		script_metrics(run.metrics),
	);

	// A cancelled script is a cancellation, not a script error.
	signal.throwIfAborted();

	if (!run.ok)
		throw new ToolFailure(
			bounded_output(format_error(run.failure, code)),
		);

	const { output, value, writes } = run;

	if (value !== undefined)
		output.push(
			typeof value === 'string' ? value : JSON.stringify(value),
		);

	// A failed commit is data loss the caller has to hear about.
	env.commit?.(writes);

	return output.join('\n') || '(no output)';
}

const max_data_depth = 32;

function check_json(value: unknown, depth = 0): void {
	if (depth > max_data_depth)
		throw new Error(
			`View data is nested deeper than ${max_data_depth}.`,
		);

	if (
		value === null ||
		typeof value === 'string' ||
		typeof value === 'boolean'
	)
		return;

	if (typeof value === 'number') {
		if (!Number.isFinite(value))
			throw new Error('View data numbers must be finite.');

		return;
	}

	if (Array.isArray(value)) {
		for (const item of value) check_json(item, depth + 1);

		return;
	}

	if (typeof value === 'object') {
		const proto = Object.getPrototypeOf(value);

		if (proto !== Object.prototype && proto !== null)
			throw new Error(
				'View data must be plain JSON objects and arrays.',
			);

		for (const item of Object.values(value))
			check_json(item, depth + 1);

		return;
	}

	throw new Error(`View data cannot hold a ${typeof value}.`);
}

export async function run_view_script(
	files: Pick<WorkspaceTools, 'read' | 'list'>,
	code: string,
	signal: AbortSignal,
): Promise<unknown> {
	if (code.length > max_script_chars)
		throw new ToolFailure(
			`Expected JavaScript of at most ${max_script_chars} characters.`,
		);

	const quota = new AbortController();
	const combined = AbortSignal.any([signal, quota.signal]);

	const run = await execute(
		code,
		combined,
		read_tools(files, quota),
		{
			timeoutMs: max_view_ms,
			memoryLimitBytes: view_bytes,
		},
	);

	// A cancelled view is a cancellation, not a script error.
	combined.throwIfAborted();

	if (!run.ok)
		throw new ToolFailure(
			bounded_output(format_error(run.failure, code)),
		);

	const { value } = run;

	if (value === undefined)
		throw new Error('The view script must return a JSON value.');
	check_json(value);
	const json = JSON.stringify(value);

	if (Buffer.byteLength(json) > max_view_data_bytes)
		throw new Error(
			`View data is larger than ${max_view_data_bytes} bytes.`,
		);

	return JSON.parse(json);
}
