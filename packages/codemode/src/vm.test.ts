import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import type {
	Failure,
	FromHost,
	FromWorker,
	Outcome,
	Output,
	Start,
	Store,
	ToolInfo,
} from './types.ts';

// The worker and the prelude are what these tests exercise, so the host
// protocol is driven directly rather than through the pool.
const require = createRequire(import.meta.url);

const wasm = new WebAssembly.Module(
	readFileSync(require.resolve('quickjs-wasi/quickjs.wasm')),
);

const worker_url = new URL('./worker.ts', import.meta.url);

function tool(name: string, description = `${name} tool.`): ToolInfo {
	return { name, description };
}

/** A JSON value as it crosses the bridge. */
type Json =
	| string
	| number
	| boolean
	| null
	| Json[]
	| { [key: string]: Json };

/** A handler sees the decoded arguments and its run's interrupt buffer. */
type Context = { interrupt: Int32Array; run: number };

/** What a handler answers for one call: a JSON value, or nothing. */
type Answer = Json | undefined | void;

/** A host handler: synchronous or not, it answers one call. */
type Handler = (
	args: Json | undefined,
	context: Context,
) => Answer | Promise<Answer>;

type Handlers = Record<string, Handler>;

/** One tool call the worker relayed to the host. */
type Call = { name: string; args: Json | undefined };

/** What the host tells a worker about a run, plus the handlers for its calls. */
type Run = {
	tools?: readonly ToolInfo[];
	store?: Store;
	run?: number;
	memoryLimitBytes?: number;
	handlers?: Handlers;
};

/** The `call` message a worker posts for one tool call. */
type WorkerCall = Extract<FromWorker, { type: 'call' }>;

/** The `result` message the host posts back for one call. */
type HostResult = Extract<FromHost, { type: 'result' }>;

/** The arguments of one call, decoded; the guest can only ever send JSON. */
function args_of(json: string | undefined): Json | undefined {
	if (json === undefined) return undefined;

	return JSON.parse(json);
}

/** The success half of an outcome, or a failing assertion naming the error. */
function succeeded(outcome: Outcome): Extract<Outcome, { ok: true }> {
	if (!outcome.ok)
		assert.fail(`the script failed: ${outcome.error.message}`);

	return outcome;
}

/** The failure an outcome reports, or a failing assertion that it succeeded. */
function failed(outcome: Outcome): Failure {
	if (outcome.ok) assert.fail('the script succeeded');

	return outcome.error;
}

/**
 * A worker speaking the host's half of the protocol: wait for `ready`, post a
 * `start`, answer every call. Handlers receive the decoded arguments and the
 * run's interrupt buffer.
 */
function harness(handlers: Handlers = {}) {
	const worker = new Worker(worker_url, { workerData: wasm });
	const output: Output[] = [];
	const calls: Call[] = [];
	const contexts = new Map<number, Context>();
	const waiting = new Map<number, (outcome: Outcome) => void>();
	let ready = 0;
	const ready_waiters: (() => void)[] = [];

	worker.on('message', (message: FromWorker) => {
		if (message.type === 'ready') {
			ready++;

			for (const resolve of ready_waiters.splice(0)) resolve();
		} else if (message.type === 'output') {
			output.push(message.item);
		} else if (message.type === 'done') {
			waiting.get(message.run)?.(message.outcome);
			waiting.delete(message.run);
		} else if (message.type === 'call') {
			void answer(message);
		}
	});

	async function answer(message: WorkerCall): Promise<void> {
		const context = contexts.get(message.run);

		assert.ok(context !== undefined, `no run ${message.run}`);

		const args = args_of(message.json);

		calls.push({ name: message.name, args });

		let ok = true;
		let json: string | undefined;

		try {
			const handler = handlers[message.name];

			if (handler === undefined)
				throw new Error(`Unknown tool "${message.name}".`);

			const value = await handler(args, context);

			json = value === undefined ? undefined : JSON.stringify(value);
		} catch (error) {
			ok = false;
			json = JSON.stringify(
				error instanceof Error ? error.message : String(error),
			);
		}

		const result: HostResult = {
			type: 'result',
			run: message.run,
			id: message.id,
			ok,
		};

		if (json !== undefined) result.json = json;

		worker.postMessage(result);
	}

	return {
		output,
		calls,
		get ready() {
			return ready;
		},
		async start(code: string, options: Run = {}): Promise<Outcome> {
			if (!ready)
				await new Promise<void>((resolve) =>
					ready_waiters.push(resolve),
				);

			const run = options.run ?? contexts.size + 1;
			const buffer = new SharedArrayBuffer(4);
			const interrupt = new Int32Array(buffer);

			contexts.set(run, { interrupt, run });

			const outcome = new Promise<Outcome>((resolve) =>
				waiting.set(run, resolve),
			);

			const start: Start = {
				type: 'start',
				run,
				code,
				tools: [...(options.tools ?? [])],
				store: options.store ?? {},
				interrupt: buffer,
			};

			if (options.memoryLimitBytes !== undefined)
				start.memoryLimitBytes = options.memoryLimitBytes;

			worker.postMessage(start);

			return outcome;
		},
		close: () => worker.terminate(),
	};
}

/** One run on a fresh worker, which is terminated afterwards. */
async function execute(code: string, options: Run = {}) {
	const box = harness(options.handlers);

	try {
		const outcome = await box.start(code, options);

		return { outcome, output: box.output, calls: box.calls };
	} finally {
		await box.close();
	}
}

void test('reports ready once and runs a script on a fresh worker', async () => {
	const { outcome, output } = await execute('return 42;');

	assert.deepEqual(outcome, {
		ok: true,
		value: 42,
		storeWrites: { set: {}, delete: [] },
	});
	assert.deepEqual(output, []);
});

void test('awaits a tool call and returns the JSON value the host answered with', async () => {
	const { outcome, calls } = await execute(
		'const value = await tools.extensions.echo({ text: "hi" }); return value;',
		{
			tools: [tool('echo')],
			handlers: { echo: (args) => args },
		},
	);

	assert.deepEqual(calls, [{ name: 'echo', args: { text: 'hi' } }]);
	assert.deepEqual(outcome, {
		ok: true,
		value: { text: 'hi' },
		storeWrites: { set: {}, delete: [] },
	});
});

void test('keeps JSON primitives and nested values intact', async () => {
	const { outcome } = await execute(
		`const [number, text, nothing, list] = await Promise.all([
			tools.extensions.value({}),
			tools.extensions.word({}),
			tools.extensions.missing({}),
			tools.extensions.list({}),
		]);
		return [number, text, nothing, list];`,
		{
			tools: [
				tool('value'),
				tool('word'),
				tool('missing'),
				tool('list'),
			],
			handlers: {
				value: () => 5,
				word: () => 'spam',
				missing: () => null,
				list: () => [1, { a: [2] }],
			},
		},
	);

	assert.deepEqual(succeeded(outcome).value, [
		5,
		'spam',
		null,
		[1, { a: [2] }],
	]);
});

void test('a tool that returns nothing resolves with undefined', async () => {
	const { outcome } = await execute(
		'return await tools.extensions.quiet({});',
		{
			tools: [tool('quiet')],
			handlers: { quiet: () => undefined },
		},
	);

	assert.equal(succeeded(outcome).value, undefined);
});

void test('rejects the call with the message the host failed with', async () => {
	const { outcome } = await execute(
		'try { await tools.extensions.fail({}); } catch (error) { return error.message; }',
		{
			tools: [tool('fail')],
			handlers: {
				fail: () => {
					throw new Error('the tool failed for this test');
				},
			},
		},
	);

	assert.equal(
		succeeded(outcome).value,
		'the tool failed for this test',
	);
});

void test('text() and console.log() are output items, not the result', async () => {
	const { outcome, output } = await execute(
		'text("hello"); console.log("count", 2); return "done";',
	);

	assert.deepEqual(output, [
		{ type: 'text', text: 'hello' },
		{ type: 'text', text: 'count 2' },
	]);
	assert.equal(succeeded(outcome).value, 'done');
});

void test('image() accepts a base64 data URI and reports the detected type', async () => {
	const { output } = await execute(
		'image("data:image/png;base64,iVBORw0KGgo=");',
	);

	assert.deepEqual(output, [
		{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
	]);
});

void test('a wait on a promise nothing can settle fails the script', async () => {
	const { outcome } = await execute('await new Promise(() => {});');

	const error = failed(outcome);

	assert.equal(error.kind, 'script');
	assert.match(error.message, /can never settle/);
});

void test('store() and load() report writes and start from the given store', async () => {
	const { outcome } = await execute(
		'const seen = load("count") ?? 0; store("count", seen + 1); store("gone", undefined); return seen;',
		{ store: { count: 4, gone: true } },
	);

	const result = succeeded(outcome);

	assert.equal(result.value, 4);
	assert.deepEqual(result.storeWrites, {
		set: { count: 5 },
		delete: ['gone'],
	});
});

void test('exit() ends the script successfully with no value', async () => {
	const { outcome, output } = await execute(
		'text("half"); exit(); return "unreachable";',
	);

	assert.equal(succeeded(outcome).value, undefined);
	assert.deepEqual(output, [{ type: 'text', text: 'half' }]);
});

void test('ALL_TOOLS, describe_tool(), search_tools() and api() answer in the worker', async () => {
	const { outcome } = await execute(
		`const names = ALL_TOOLS.map((entry) => entry.name).join(",");
		const sample = await describe_tool("extensions.echo");
		const found = (await search_tools("echo")).map((entry) => entry.name);
		const catalogue = await api();
		const absent = await describe_tool("nothing");
		return { names, sample, found, has_echo: catalogue.includes("echo"), absent };`,
		{
			tools: [tool('echo', 'Echo the arguments back.'), tool('read')],
		},
	);

	const value = succeeded(outcome).value as {
		names: string;
		sample: string;
		found: string[];
		has_echo: boolean;
		absent: unknown;
	};

	assert.equal(value.names, 'extensions.echo,extensions.read');
	assert.match(value.sample, /echo/);
	assert.deepEqual(value.found, ['extensions.echo']);
	assert.equal(value.has_echo, true);
	assert.equal(value.absent, undefined);
});

void test('a member that does not exist names the tool that does', async () => {
	const { outcome } = await execute(
		'return tools.extensions.echoo({});',
		{
			tools: [tool('echo')],
		},
	);

	const error = failed(outcome);

	assert.equal(error.kind, 'script');
	assert.match(
		error.message,
		/tools\.extensions\.echoo does not exist/,
	);
	assert.match(
		error.message,
		/Did you mean tools\.extensions\.echo\?/,
	);
});

void test('a script that does not compile fails as a script error with its line', async () => {
	const { outcome } = await execute('const = 1;');

	const error = failed(outcome);

	assert.equal(error.kind, 'script');
	assert.equal(error.name, 'SyntaxError');
	assert.ok(error.stack);
	assert.match(error.stack, /codemode\.js:1/);
});

void test('the guest sees no host globals and cannot forge the bridge', async () => {
	const { outcome } = await execute(
		'return [typeof process, typeof require, typeof fetch, typeof setTimeout, typeof bridge, typeof WebAssembly].join(",");',
	);

	assert.equal(
		succeeded(outcome).value,
		'undefined,undefined,undefined,undefined,undefined,undefined',
	);
});

void test('a script cannot patch a built-in the bridge relies on', async () => {
	const { outcome } = await execute(
		'const list = [1, 2]; Array.prototype.toJSON = () => "forged"; return list;',
	);

	assert.deepEqual(succeeded(outcome).value, [1, 2]);
});

void test('an interrupted script reports a cancelled run', async () => {
	const box = harness({
		block: (_args, context) => {
			Atomics.store(context.interrupt, 0, 1);
		},
	});

	let stop: ReturnType<typeof setTimeout> | undefined;

	try {
		const stuck = new Promise<never>((_resolve, reject) => {
			stop = setTimeout(
				() => reject(new Error('the worker did not stop')),
				10_000,
			);
		});

		const outcome = await Promise.race([
			box.start('await tools.extensions.block({}); while (true) {}', {
				tools: [tool('block')],
			}),
			stuck,
		]);

		assert.equal(failed(outcome).kind, 'cancelled');
	} finally {
		clearTimeout(stop);
		await box.close();
	}
});

void test('a worker runs a second script on a new VM after the first ended', async () => {
	const box = harness();

	try {
		const first = await box.start(
			'globalThis.left = 1; return typeof left;',
			{ run: 1 },
		);

		const second = await box.start('return typeof left;', { run: 2 });

		assert.equal(succeeded(first).value, 'number');
		assert.equal(succeeded(second).value, 'undefined');
		assert.equal(box.ready, 1);
	} finally {
		await box.close();
	}
});

void test('a script that exceeds the store limit fails with the limit', async () => {
	const { outcome } = await execute(
		'store("big", "x".repeat(300 * 1024)); return "after";',
	);

	assert.match(
		failed(outcome).message,
		/more than the limit of 262144/,
	);
});
