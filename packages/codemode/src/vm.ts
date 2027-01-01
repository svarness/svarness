import {
	JSException,
	MAX_STACK_SIZE,
	QuickJS,
	type JSValueHandle,
} from 'quickjs-wasi';
import { script_catalog } from './discovery.ts';
import { PRELUDE_SOURCE } from './prelude.ts';
import type {
	Failure,
	FromWorker,
	Outcome,
	Output,
	Store,
	ToolInfo,
	Writes,
} from './types.ts';

/** Promise jobs run between two interrupt polls: one job may execute very few opcodes. */
const jobs_per_poll = 50;

const prelude_file = 'codemode-prelude.js';

/** Shares its first line with the script, so reported lines match the code as written. */
const script_file = 'codemode.js';

export type VmStart = {
	run: number;
	code: string;
	tools: readonly ToolInfo[];
	store: Store;
	memoryLimitBytes?: number;
	/** The host writes 1 here to end the run; QuickJS polls it while the script runs. */
	interrupt: Int32Array;
	wasm: WebAssembly.Module;
};

export type VmTransport = {
	/** Every message for the host, posted synchronously from inside a VM callback. */
	post(message: FromWorker): void;
	/** A discovery global, answered in the worker with no round trip to the host. */
	respond(name: string, json: string | undefined): string | undefined;
};

export type VmSession = {
	/** Hand the VM one tool result. Safe to call after the run has ended. */
	deliver(result: VmResult): void;
};

export type VmResult = { id: number; ok: boolean; json?: string };

type Report = { ok: boolean; payload?: string; writes?: string };

type Queued = { id: number; name: string; json?: string };

class BridgeError extends Error {}

/**
 * QuickJS writes engine diagnostics to fd 1 and 2, and the default shim would
 * forward them to the host's stdout and stderr. That output belongs to the host
 * application, so it is discarded; reporting every byte as written keeps libc
 * from retrying.
 */
function discard_output(memory: WebAssembly.Memory) {
	return {
		fd_write(
			_fd: number,
			iovs_ptr: number,
			iovs_len: number,
			nwritten_ptr: number,
		) {
			const view = new DataView(memory.buffer);
			let written = 0;

			for (let index = 0; index < iovs_len; index++) {
				written += view.getUint32(iovs_ptr + index * 8 + 4, true);
			}

			view.setUint32(nwritten_ptr, written, true);

			return 0;
		},
	};
}

function message_of(error: unknown): string {
	return error instanceof Error && error.message
		? error.message
		: String(error);
}

function failure_of(error: unknown): Failure {
	const failure: Failure = {
		kind: 'sandbox',
		message: message_of(error),
	};

	if (error instanceof Error && error.name) failure.name = error.name;

	if (error instanceof Error && error.stack)
		failure.stack = error.stack;

	return failure;
}

function cancelled(): Failure {
	return {
		kind: 'cancelled',
		message: 'The script was cancelled before it finished.',
	};
}

function script_failure(json: string | undefined): Failure {
	if (json === undefined)
		throw new BridgeError('the script error is missing');

	const parsed: unknown = JSON.parse(json);

	if (typeof parsed !== 'object' || parsed === null)
		throw new BridgeError('the script error is not an object');

	const { name, message, stack } = parsed as Record<string, unknown>;

	if (typeof message !== 'string')
		throw new BridgeError('the script error is malformed');

	const failure: Failure = { kind: 'script', message };

	if (typeof name === 'string' && name) failure.name = name;

	if (typeof stack === 'string' && stack) failure.stack = stack;

	return failure;
}

function store_writes(json: string | undefined): Writes {
	if (json === undefined)
		throw new BridgeError('the store writes are missing');

	const parsed: unknown = JSON.parse(json);

	if (typeof parsed !== 'object' || parsed === null)
		throw new BridgeError('the store writes are not an object');

	const { set, delete: remove } = parsed as Record<string, unknown>;

	if (typeof set !== 'object' || set === null || Array.isArray(set))
		throw new BridgeError('the stored values are not an object');

	if (
		!Array.isArray(remove) ||
		remove.some((key) => typeof key !== 'string')
	)
		throw new BridgeError(
			'the deleted keys are not a list of strings',
		);

	return { set: set as Store, delete: remove };
}

/** Values cross as JSON text, so the guest never runs host code to convert them. */
function serialize_store(store: Store): string {
	const serialized: Record<string, string> = {};

	for (const [key, value] of Object.entries(store)) {
		const json = JSON.stringify(value);

		if (json !== undefined) serialized[key] = json;
	}

	return JSON.stringify(serialized);
}

function optional(
	handle: JSValueHandle | undefined,
): string | undefined {
	if (handle === undefined || !handle.isString) return undefined;

	return handle.toString();
}

/**
 * One script in its own QuickJS VM. The VM runs in a worker thread, one run at
 * a time; the worker disposes it as soon as the script has its outcome, so a
 * reuse of the thread never inherits anything.
 *
 * Tool calls leave through {@link VmTransport.post} and come back through
 * {@link VmSession.deliver}. The VM never runs while the host is handling a
 * message: `post` is only ever called from inside a VM callback, and the host
 * answers from its own event loop.
 */
export async function start_vm(
	start: VmStart,
	transport: VmTransport,
): Promise<VmSession> {
	const vm = await QuickJS.create({
		wasm: start.wasm,
		memoryLimit: start.memoryLimitBytes,
		// Without a guard, deep recursion overflows the wasm stack and traps
		// instead of throwing a RangeError the script can catch.
		maxStackSize: MAX_STACK_SIZE,
		interruptHandler: () => interrupted(),
		wasi: discard_output,
	});

	// `executePendingJobs()` runs the queue to empty with no chance to
	// interrupt. Jobs run one at a time through these exports instead, so
	// `while (true) await null` is interruptible; quickjs-wasi is pinned.
	const engine = vm._getExports();

	let disposed = false;
	let finished = false;
	/** The outcome the VM reported, or the failure that ended it before it could. */
	let report: Report | undefined;
	let forced: Failure | undefined;
	/** Discovery calls waiting for the worker to answer them. */
	const globals: Queued[] = [];

	function interrupted(): boolean {
		return Atomics.load(start.interrupt, 0) !== 0;
	}

	/** The worker answers discovery globals itself, so their result never leaves the thread. */
	function answer_globals(): void {
		while (globals.length > 0) {
			const call = globals.shift()!;
			let ok = true;
			let json: string | undefined;

			try {
				json = transport.respond(call.name, call.json);
			} catch (error) {
				ok = false;
				json = JSON.stringify(message_of(error));
			}

			answer(call.id, ok, json);
		}
	}

	function answer(
		id: number,
		ok: boolean,
		json: string | undefined,
	): void {
		vm.withScope(() => {
			vm.callFunction(
				settle,
				api,
				vm.newNumber(id),
				ok ? vm.true : vm.false,
				json === undefined ? vm.undefined : vm.newString(json),
			);
		});
	}

	function drain_jobs(): number {
		let jobs = 0;

		while (engine.qjs_is_job_pending()) {
			// A job only fails for an uncatchable error, such as an interrupt.
			if (engine.qjs_execute_pending_job() < 0)
				throw new Error('A promise job failed.');

			if (++jobs % jobs_per_poll === 0 && interrupted())
				throw new Error('Execution interrupted.');
		}

		return jobs;
	}

	/** Run the script until it waits for the host, or has its outcome. */
	function advance(): void {
		if (disposed) return;

		if (finished) {
			complete();

			return;
		}

		try {
			for (;;) {
				const jobs = drain_jobs();

				if (finished) break;

				if (globals.length > 0) {
					answer_globals();
					continue;
				}

				if (jobs === 0) break;
			}

			// Nothing pending on the host and nothing left to run: the script is
			// waiting on a promise no one can settle.
			if (!finished) {
				vm.withScope(() => {
					vm.callFunction(stalled, api);
				});
			}
		} catch (error) {
			fail(error);
		}

		// A script that is waiting for the host keeps its VM: the run has no
		// outcome yet.
		if (finished) complete();
	}

	/** The run ends before the script could report: an interrupt, or a sandbox fault. */
	function fail(error: unknown): void {
		if (finished) return;

		report = undefined;
		forced = interrupted() ? cancelled() : failure_of(error);
		finished = true;
	}

	function outcome(): Outcome {
		if (forced !== undefined) return { ok: false, error: forced };

		if (report === undefined)
			return {
				ok: false,
				error: {
					kind: 'sandbox',
					message: 'The script ended without a result.',
				},
			};

		try {
			if (!report.ok)
				return { ok: false, error: script_failure(report.payload) };

			return {
				ok: true,
				value:
					report.payload === undefined
						? undefined
						: JSON.parse(report.payload),
				storeWrites: store_writes(report.writes),
			};
		} catch (error) {
			return {
				ok: false,
				error: {
					kind: 'sandbox',
					message:
						error instanceof BridgeError
							? `Sandbox bridge broken: ${error.message}. The script may have modified built-ins such as a prototype's toJSON.`
							: `Sandbox host failed: ${message_of(error)}`,
				},
			};
		}
	}

	/** Report once, after the VM is gone, so a reused thread inherits nothing. */
	function complete(): void {
		if (disposed) return;

		disposed = true;

		const result = outcome();

		try {
			vm.dispose();
		} catch {}

		transport.post({ type: 'done', run: start.run, outcome: result });
	}

	const bridge = vm.newFunction('bridge', (kind, a, b, c) => {
		const type = kind.toString();

		if (type === 'call') {
			const name = b === undefined ? '' : b.toString();
			const json = optional(c);

			const call: FromWorker = {
				type: 'call',
				run: start.run,
				id: a.toNumber(),
				name,
			};

			if (json !== undefined) call.json = json;

			transport.post(call);
		} else if (type === 'global') {
			globals.push({
				id: a.toNumber(),
				name: b === undefined ? '' : b.toString(),
				json: optional(c),
			});
		} else if (type === 'output') {
			const item: Output =
				a.toString() === 'image'
					? {
							type: 'image',
							data: b === undefined ? '' : b.toString(),
							mimeType: c === undefined ? '' : c.toString(),
						}
					: {
							type: 'text',
							text: b === undefined ? '' : b.toString(),
						};

			transport.post({ type: 'output', run: start.run, item });
		} else if (type === 'done' && !finished) {
			finished = true;
			report = {
				ok: a.toBoolean(),
				payload: optional(b),
				writes: optional(c),
			};
		}

		return vm.undefined;
	});

	const tools_json = JSON.stringify(
		script_catalog(start.tools).map(({ tool, parts }) => ({
			name: tool.name,
			description: tool.description ?? '',
			parts,
		})),
	);

	const api = vm.withScope((scope) =>
		scope.escape(
			vm.callFunction(
				vm.evalCode(PRELUDE_SOURCE, prelude_file),
				vm.undefined,
				bridge,
				vm.newString(tools_json),
				vm.newString(serialize_store(start.store)),
			),
		),
	);

	const settle = api.getProp('settle');
	const run_script = api.getProp('run');
	const stalled = api.getProp('stalled');

	try {
		vm.withScope(() => {
			const script = vm.evalCode(
				`(async () => {${start.code}\n})`,
				script_file,
			);

			vm.callFunction(run_script, api, script);
		});
	} catch (error) {
		// A script that does not compile never reports for itself.
		if (!finished) {
			if (interrupted()) fail(error);
			else if (!(error instanceof JSException)) fail(error);
			else {
				report = {
					ok: false,
					payload: JSON.stringify({
						name: error.name,
						message: error.message,
						stack: `${error.name}: ${error.message}${
							error.stack ? `\n${error.stack}` : ''
						}`,
					}),
				};
				finished = true;
			}
		}
	}

	advance();

	return {
		deliver(result) {
			if (finished || disposed) return;

			try {
				answer(result.id, result.ok, result.json);
			} catch (error) {
				fail(error);
				complete();

				return;
			}

			advance();
		},
	};
}
