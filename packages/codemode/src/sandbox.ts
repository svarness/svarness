import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { script_view } from './discovery.ts';
import type {
	Failure,
	FromHost,
	FromWorker,
	Metrics,
	Outcome,
	Output,
	PoolOptions,
	Result,
	RunOptions,
	Start,
	Store,
	Tool,
	ToolInfo,
} from './types.ts';

/** Compiled once per process; every thread instantiates the same module. */
let compiled: WebAssembly.Module | undefined;

function wasm() {
	if (!compiled) {
		const require = createRequire(import.meta.url);

		const bytes = readFileSync(
			require.resolve('quickjs-wasi/quickjs.wasm'),
		);

		compiled = new WebAssembly.Module(bytes);
	}

	return compiled;
}

function metrics(part: Partial<Metrics> = {}): Metrics {
	return {
		queueMs: 0,
		startupMs: 0,
		elapsedMs: 0,
		toolMs: 0,
		calls: 0,
		failures: 0,
		inputBytes: 0,
		outputBytes: 0,
		reused: false,
		...part,
	};
}

function cancelled(signal?: AbortSignal): Failure {
	const reason = signal?.reason;

	// A bare abort() carries Node's own AbortError wording, which says nothing
	// about the script.
	if (
		reason instanceof Error &&
		reason.message &&
		reason.name !== 'AbortError'
	)
		return { kind: 'cancelled', message: reason.message };

	if (typeof reason === 'string' && reason)
		return { kind: 'cancelled', message: reason };

	return { kind: 'cancelled', message: 'The script was cancelled.' };
}

function sandbox_error(error: unknown): Failure {
	const failure: Failure = {
		kind: 'sandbox',
		message:
			error instanceof Error && error.message
				? error.message
				: String(error),
	};

	if (error instanceof Error) {
		if (error.name) failure.name = error.name;

		if (error.stack) failure.stack = error.stack;
	}

	return failure;
}

function tool_message(error: unknown, name: string) {
	if (error instanceof Error && error.message) return error.message;

	if (typeof error === 'string' && error) return error;

	return `Tool "${name}" failed.`;
}

function tool_info(tools: readonly Tool[]): ToolInfo[] {
	return tools.map((tool) => {
		const info: ToolInfo = { name: tool.name };

		if (tool.description !== undefined)
			info.description = tool.description;

		if (tool.inputSchema !== undefined)
			info.inputSchema = tool.inputSchema;

		if (tool.outputSchema !== undefined)
			info.outputSchema = tool.outputSchema;

		if (tool.group !== undefined) info.group = tool.group;

		if (tool.script_path !== undefined)
			info.script_path = tool.script_path;

		return info;
	});
}

/** JSON payload the worker turns back into a value or a thrown Error. */
function json(value: unknown) {
	return value === undefined ? undefined : JSON.stringify(value);
}

function output_bytes(value: unknown, output: readonly Output[]) {
	let bytes = 0;

	try {
		const text = json(value);

		if (text !== undefined) bytes += Buffer.byteLength(text);
	} catch {}

	for (const item of output)
		bytes +=
			item.type === 'text'
				? Buffer.byteLength(item.text)
				: Buffer.byteLength(item.data);

	return bytes;
}

function is_output(item: unknown): item is Output {
	if (!item || typeof item !== 'object') return false;

	const output = item as Output;

	if (output.type === 'text') return typeof output.text === 'string';

	return (
		output.type === 'image' &&
		typeof output.data === 'string' &&
		typeof output.mimeType === 'string'
	);
}

function is_outcome(value: unknown): value is Outcome {
	if (!value || typeof value !== 'object') return false;

	const outcome = value as Outcome;

	if (outcome.ok === true) {
		const writes = outcome.storeWrites;

		return (
			!!writes &&
			typeof writes.set === 'object' &&
			Array.isArray(writes.delete)
		);
	}

	if (outcome.ok !== false) return false;

	const error = outcome.error;

	return (
		!!error &&
		typeof error === 'object' &&
		typeof error.kind === 'string' &&
		typeof error.message === 'string'
	);
}

class RunError extends Error {
	failure: Failure;

	constructor(failure: Failure) {
		super(failure.message);
		this.failure = failure;
	}
}

type Job = {
	code: string;
	tools: Map<string, Tool>;
	info: ToolInfo[];
	selectTool?: RunOptions['selectTool'];
	store: Store;
	signal?: AbortSignal;
	timeoutMs: number;
	memoryLimitBytes?: number;
};

type Run = {
	id: number;
	job: Job;
	/** Aborted when the script ends, so late tool calls see a signal. */
	controller: AbortController;
	/** Host stores 1 here to interrupt the guest loop before termination. */
	interrupt: Int32Array;
	startedAt: number;
	reused: boolean;
	startupMs: number;
	queueMs: number;
	settled: boolean;
	output: Output[];
	toolMs: number;
	calls: number;
	failures: number;
	inputBytes: number;
	timer?: ReturnType<typeof setTimeout>;
	detach?: () => void;
	settle(outcome: Outcome): void;
	resolve(result: Result): void;
};

type Slot = {
	worker: Worker;
	spawnedAt: number;
	runs: number;
	busy: boolean;
	dead: boolean;
	spawned: Promise<void>;
	ending?: Promise<void>;
	timer?: ReturnType<typeof setTimeout>;
	run?: Run;
	started?: () => void;
	failed?: (error: unknown) => void;
};

type Waiter = {
	resolve(slot: Slot): void;
	reject(failure: Failure): void;
};

type Claim = {
	slot: Slot;
	reused: boolean;
	startupMs: number;
	queueMs: number;
};

/**
 * A pool of QuickJS worker threads. Every run gets a fresh VM; a thread is
 * reused only after its VM was disposed normally, and is terminated when the
 * script is cancelled or times out, or when its idle window closes.
 */
export class Sandbox {
	#max_workers: number;
	#idle_ms: number;
	#slots: Slot[] = [];
	/** Terminating threads still count towards `maxWorkers` until they exit. */
	#ending = new Set<Promise<void>>();
	#queue: Waiter[] = [];
	#closed = false;
	#next_run = 1;

	constructor(options: PoolOptions = {}) {
		const max = options.maxWorkers ?? 2;
		const idle = options.idleMs ?? 0;

		this.#max_workers =
			Number.isFinite(max) && max >= 1 ? Math.floor(max) : 2;
		this.#idle_ms = Number.isNaN(idle) || idle < 0 ? 0 : idle;
	}

	get size() {
		return this.#slots.length + this.#ending.size;
	}

	get busy() {
		let busy = 0;

		for (const slot of this.#slots) if (slot.busy) busy++;

		return busy;
	}

	async execute(
		code: string,
		options: RunOptions = {},
	): Promise<Result> {
		const tools = options.tools ?? [];
		const names = new Set<string>();

		for (const tool of tools) {
			if (names.has(tool.name))
				throw new Error(`Duplicate tool name: "${tool.name}".`);

			names.add(tool.name);
		}

		if (this.#closed)
			return this.#fail({
				kind: 'sandbox',
				message: 'Sandbox is closed.',
			});

		const queued_at = performance.now();

		const job: Job = {
			code,
			tools: new Map(tools.map((tool) => [tool.name, tool])),
			info: tool_info(tools),
			selectTool: options.selectTool,
			store: options.store ?? {},
			signal: options.signal,
			timeoutMs: options.timeoutMs ?? Infinity,
			memoryLimitBytes: options.memoryLimitBytes,
		};

		let claim: Claim;

		try {
			claim = await this.#claim(job, queued_at);
		} catch (error) {
			return this.#fail(
				error instanceof RunError
					? error.failure
					: sandbox_error(error),
			);
		}

		const result = await this.#run(claim.slot, job, claim);

		await this.#release(claim.slot);

		return result;
	}

	async close() {
		this.#closed = true;

		const failure: Failure = {
			kind: 'cancelled',
			message: 'Sandbox closed before the script finished.',
		};

		for (const waiter of this.#queue.splice(0))
			waiter.reject(failure);

		const ending: Promise<void>[] = [];

		// Cancelling a run removes its slot from the pool, so the loop walks a
		// snapshot taken before the first removal.
		const slots = this.#slots.slice();

		for (const slot of slots) {
			if (slot.run) this.#cancel(slot, slot.run, failure);

			ending.push(this.#terminate(slot));
		}

		await Promise.all(ending);
	}

	#fail(error: Failure, output: Output[] = []): Result {
		return { ok: false, error, output, metrics: metrics() };
	}

	async #claim(job: Job, queued_at: number): Promise<Claim> {
		const { slot, reused, waited } = await this.#acquire(job);

		const started = async (failure: Failure): Promise<never> => {
			await this.#release(slot);

			throw new RunError(failure);
		};

		try {
			await slot.spawned;
		} catch (error) {
			// A close during startup stops the worker before its ready message,
			// and that is still the caller's run being cancelled.
			return started(
				this.#closed
					? {
							kind: 'cancelled',
							message: 'Sandbox closed before the script started.',
						}
					: sandbox_error(error),
			);
		}

		// The sandbox may have been closed, or the caller stopped waiting,
		// between claiming this slot and the worker being ready.
		if (this.#closed)
			return started({
				kind: 'cancelled',
				message: 'Sandbox closed before the script started.',
			});

		if (slot.dead)
			return started(
				sandbox_error(
					new Error(
						'The sandbox worker stopped before the script started.',
					),
				),
			);

		if (job.signal?.aborted) return started(cancelled(job.signal));

		return {
			slot,
			reused,
			startupMs: reused ? 0 : performance.now() - slot.spawnedAt,
			queueMs: waited ? performance.now() - queued_at : 0,
		};
	}

	#capacity() {
		return this.#slots.length + this.#ending.size;
	}

	#acquire(
		job: Job,
	): Promise<{ slot: Slot; reused: boolean; waited: boolean }> {
		return new Promise((resolve, reject) => {
			const idle = this.#slots.find(
				(slot) => !slot.busy && !slot.dead,
			);

			if (idle) {
				this.#hold(idle);
				resolve({ slot: idle, reused: idle.runs > 0, waited: false });

				return;
			}

			if (this.#capacity() < this.#max_workers) {
				const slot = this.#spawn();

				this.#hold(slot);
				resolve({ slot, reused: false, waited: false });

				return;
			}

			const signal = job.signal;

			if (signal?.aborted) {
				reject(new RunError(cancelled(signal)));

				return;
			}

			let done = false;

			const waiter: Waiter = {
				resolve(slot) {
					if (done) return;
					done = true;
					signal?.removeEventListener('abort', on_abort);
					resolve({ slot, reused: slot.runs > 0, waited: true });
				},
				reject(failure) {
					if (done) return;
					done = true;
					signal?.removeEventListener('abort', on_abort);
					reject(new RunError(failure));
				},
			};

			const on_abort = () => this.#forget(waiter, cancelled(signal));

			signal?.addEventListener('abort', on_abort, { once: true });
			this.#queue.push(waiter);
		});
	}

	#forget(waiter: Waiter, failure: Failure) {
		const at = this.#queue.indexOf(waiter);

		if (at >= 0) this.#queue.splice(at, 1);

		waiter.reject(failure);
	}

	/** Give a slot to a queued run, or spawn one when capacity allows. */
	#drain() {
		while (this.#queue.length && !this.#closed) {
			const idle = this.#slots.find(
				(slot) => !slot.busy && !slot.dead,
			);

			if (idle) {
				const waiter = this.#queue.shift()!;

				this.#hold(idle);
				waiter.resolve(idle);

				continue;
			}

			if (this.#capacity() >= this.#max_workers) return;

			const waiter = this.#queue.shift()!;
			const slot = this.#spawn();

			this.#hold(slot);
			waiter.resolve(slot);
		}
	}

	/** Keep a slot for a run: referenced, busy and not retiring. */
	#hold(slot: Slot) {
		slot.busy = true;
		slot.worker.ref();

		if (slot.timer) {
			clearTimeout(slot.timer);
			slot.timer = undefined;
		}
	}

	#spawn() {
		const spawnedAt = performance.now();

		const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
		const url = new URL(`./worker.${extension}`, import.meta.url);

		const worker = new Worker(url, {
			workerData: wasm(),
			execArgv: [],
		});

		let started = () => {};
		let failed = (_error: unknown) => {};

		const spawned = new Promise<void>((resolve, reject) => {
			started = resolve;
			failed = reject;
		});

		const slot: Slot = {
			worker,
			spawnedAt,
			runs: 0,
			busy: false,
			dead: false,
			spawned,
			started,
			failed,
		};

		// A spawn failure that no caller awaits must not become unhandled.
		slot.spawned.catch(() => {});
		this.#slots.push(slot);

		worker.on('message', (message: FromWorker) =>
			this.#on_message(slot, message),
		);
		worker.on('error', (error) => this.#on_error(slot, error));
		worker.on('exit', (code) => this.#on_exit(slot, code));

		return slot;
	}

	async #release(slot: Slot) {
		slot.run = undefined;
		slot.busy = false;

		if (!slot.dead) slot.runs++;

		this.#drain();

		if (slot.dead) return this.#terminate(slot);

		// A queued run took this slot.
		if (slot.busy) return;

		if (this.#closed || this.#idle_ms <= 0)
			return this.#terminate(slot);

		if (this.#idle_ms !== Infinity) {
			slot.timer = setTimeout(() => {
				slot.timer = undefined;

				void this.#terminate(slot);
			}, this.#idle_ms);
			slot.timer.unref?.();
		}

		// An idle worker must not keep the host process alive.
		slot.worker.unref();
	}

	#terminate(slot: Slot): Promise<void> {
		if (slot.ending) return slot.ending;

		slot.dead = true;

		if (slot.timer) {
			clearTimeout(slot.timer);
			slot.timer = undefined;
		}

		const at = this.#slots.indexOf(slot);

		if (at >= 0) this.#slots.splice(at, 1);

		slot.failed?.(
			new Error('The sandbox worker stopped before it was ready.'),
		);
		slot.started = undefined;
		slot.failed = undefined;

		const ending = slot.worker.terminate().then(
			() => {},
			() => {},
		);

		slot.ending = ending;
		this.#ending.add(ending);
		void ending.then(() => {
			this.#ending.delete(ending);
			this.#drain();
		});

		return ending;
	}

	#run(slot: Slot, job: Job, claim: Claim): Promise<Result> {
		const run: Run = {
			id: this.#next_run++,
			job,
			controller: new AbortController(),
			interrupt: new Int32Array(new SharedArrayBuffer(4)),
			startedAt: performance.now(),
			reused: claim.reused,
			startupMs: claim.startupMs,
			queueMs: claim.queueMs,
			settled: false,
			output: [],
			toolMs: 0,
			calls: 0,
			failures: 0,
			inputBytes: 0,
			settle: () => {},
			resolve: () => {},
		};

		return new Promise<Result>((resolve) => {
			run.resolve = resolve;
			slot.run = run;

			run.settle = (outcome) => {
				if (run.settled) return;

				if (run.timer !== undefined) clearTimeout(run.timer);

				run.settled = true;
				run.detach?.();

				// Whatever the run ended with, no tool call may outlive it.
				run.controller.abort(
					new Error(
						outcome.ok
							? 'The script finished.'
							: outcome.error.message,
					),
				);

				const shared = metrics({
					queueMs: run.queueMs,
					startupMs: run.startupMs,
					elapsedMs: performance.now() - run.startedAt,
					toolMs: run.toolMs,
					calls: run.calls,
					failures: run.failures,
					inputBytes: run.inputBytes,
					outputBytes: output_bytes(
						outcome.ok ? outcome.value : undefined,
						run.output,
					),
					reused: run.reused,
				});

				run.resolve(
					outcome.ok
						? {
								ok: true,
								value: outcome.value,
								storeWrites: outcome.storeWrites,
								output: [...run.output],
								metrics: shared,
							}
						: {
								ok: false,
								error: outcome.error,
								output: [...run.output],
								metrics: shared,
							},
				);
			};

			const signal = job.signal;

			if (signal?.aborted) {
				this.#cancel(slot, run, cancelled(signal));

				return;
			}

			if (signal) {
				const on_abort = () =>
					this.#cancel(slot, run, cancelled(signal));

				signal.addEventListener('abort', on_abort, { once: true });
				run.detach = () =>
					signal.removeEventListener('abort', on_abort);
			}

			if (Number.isFinite(job.timeoutMs))
				run.timer = setTimeout(
					() =>
						this.#cancel(slot, run, {
							kind: 'timeout',
							message: `Timed out after ${job.timeoutMs} ms.`,
						}),
					Math.max(0, job.timeoutMs),
				);

			run.startedAt = performance.now();

			const message: Start = {
				type: 'start',
				run: run.id,
				code: job.code,
				tools: job.info,
				store: job.store,
				interrupt: run.interrupt.buffer as SharedArrayBuffer,
			};

			if (job.selectTool) message.selectTool = true;

			if (job.memoryLimitBytes !== undefined)
				message.memoryLimitBytes = job.memoryLimitBytes;

			slot.worker.postMessage(message);
		});
	}

	/** Interrupt the guest, then take the thread down; it never returns by itself. */
	#cancel(slot: Slot, run: Run, error: Failure) {
		if (run.settled) return;

		Atomics.store(run.interrupt, 0, 1);
		Atomics.notify(run.interrupt, 0);

		void this.#terminate(slot);
		run.settle({ ok: false, error });
	}

	#on_message(slot: Slot, message: FromWorker) {
		if (!message || typeof message !== 'object')
			return this.#broken(
				slot,
				'The sandbox sent an unreadable message.',
			);

		if (message.type === 'ready') {
			slot.started?.();
			slot.started = undefined;
			slot.failed = undefined;

			return;
		}

		const run = slot.run;

		if (!run || run.settled || message.run !== run.id) return;

		if (message.type === 'output') {
			if (!is_output(message.item))
				return this.#broken(
					slot,
					'The sandbox sent an invalid output item.',
				);

			run.output.push(message.item);

			return;
		}

		if (message.type === 'done') {
			if (!is_outcome(message.outcome))
				return this.#broken(
					slot,
					'The sandbox sent an invalid outcome.',
				);

			return run.settle(message.outcome);
		}

		if (message.type === 'search')
			return void this.#search(slot, run, message).catch((error) =>
				this.#on_error(slot, error),
			);

		if (message.type === 'call') {
			if (
				!Number.isSafeInteger(message.id) ||
				typeof message.name !== 'string' ||
				(message.json !== undefined &&
					typeof message.json !== 'string')
			)
				return this.#broken(
					slot,
					'The sandbox sent an invalid tool call.',
				);

			return void this.#call(slot, run, message);
		}

		return this.#broken(slot, 'The sandbox sent an unknown message.');
	}

	#broken(slot: Slot, message: string) {
		const run = slot.run;

		if (run) this.#cancel(slot, run, { kind: 'sandbox', message });
		else void this.#terminate(slot);
	}

	async #search(
		slot: Slot,
		run: Run,
		message: Extract<FromWorker, { type: 'search' }>,
	) {
		try {
			const view = script_view(run.job.info);
			const preferred = await run.job.selectTool?.(
				message.query,
				view,
				run.controller.signal,
			);

			if (view.some((tool) => tool.name === preferred))
				message.preferred = preferred;
		} catch {
			// Selection is optional; never expose a host error to the script.
		}

		if (!run.settled && !slot.dead) slot.worker.postMessage(message);
	}

	async #call(
		slot: Slot,
		run: Run,
		message: Extract<FromWorker, { type: 'call' }>,
	) {
		const at = performance.now();

		run.calls++;

		let ok = false;
		let payload: string | undefined;

		try {
			const tool = run.job.tools.get(message.name);

			if (!tool)
				throw new Error(
					`Unknown tool "${message.name}". Call ALL_TOOLS for the names this run can use.`,
				);

			let args: unknown;

			if (message.json !== undefined) {
				try {
					args = JSON.parse(message.json);
				} catch {
					throw new Error(
						`Arguments for tool "${message.name}" were not valid JSON.`,
					);
				}
			}

			const value = await tool.execute(args, {
				signal: run.controller.signal,
			});

			try {
				payload = json(value);
			} catch {
				throw new Error(
					`The result of tool "${message.name}" is not JSON.`,
				);
			}

			ok = true;

			if (payload !== undefined)
				run.inputBytes += Buffer.byteLength(payload);
		} catch (error) {
			run.failures++;
			payload = JSON.stringify(tool_message(error, message.name));
		} finally {
			run.toolMs += performance.now() - at;
		}

		if (run.settled || slot.dead) return;

		const reply: FromHost = {
			type: 'result',
			run: run.id,
			id: message.id,
			ok,
		};

		if (payload !== undefined) reply.json = payload;

		slot.worker.postMessage(reply);
	}

	#on_error(slot: Slot, error: unknown) {
		const run = slot.run;

		void this.#terminate(slot);

		if (run) run.settle({ ok: false, error: sandbox_error(error) });
		else slot.failed?.(error);
	}

	#on_exit(slot: Slot, code: number) {
		const run = slot.run;
		const expected = slot.ending !== undefined;

		void this.#terminate(slot);

		if (!run || expected) return;

		run.settle({
			ok: false,
			error: {
				kind: 'sandbox',
				message:
					code === 0
						? 'The sandbox worker stopped before the script finished.'
						: `The sandbox worker exited with code ${code}.`,
			},
		});
	}
}
