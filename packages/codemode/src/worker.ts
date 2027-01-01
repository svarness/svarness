import { parentPort, workerData } from 'node:worker_threads';
import { render_tool_sample } from './declarations.ts';
import { api, script_view, search_view } from './discovery.ts';
import type {
	FromHost,
	FromWorker,
	Outcome,
	Search,
	Start,
	ToolInfo,
} from './types.ts';
import {
	start_vm,
	type Queued,
	type VmSession,
	type VmStart,
} from './vm.ts';

/**
 * Worker thread entry: one QuickJS VM per run, on a thread the host can
 * terminate. The host sends a `start` for each script and answers the calls the
 * worker relays; `ready` is sent once, so the host knows the thread is usable.
 * A reused thread only ever runs a new VM, and only after the previous one was
 * disposed and its `done` was sent.
 */

const port = parentPort;

if (port === null)
	throw new Error('The codemode worker must run in a thread.');

const wasm = workerData;

if (!(wasm instanceof WebAssembly.Module))
	throw new Error(
		'The codemode worker needs a compiled WebAssembly module as its worker data.',
	);

function message_of(error: unknown): string {
	return error instanceof Error && error.message
		? error.message
		: String(error);
}

function failure(message: string): Outcome {
	return { ok: false, error: { kind: 'sandbox', message } };
}

/** Only searches that can use a host preference need a round trip. */
function respond(
	tools: readonly ToolInfo[],
	call: Queued,
	selectTool: boolean,
): string | undefined | Search {
	if ('query' in call) {
		const { query, limit, preferred } = call;

		return JSON.stringify(
			search_view(script_view(tools), query, limit, preferred),
		);
	}

	const { name, json } = call;
	let args: unknown[] = [];

	if (json !== undefined) {
		const parsed: unknown = JSON.parse(json);

		if (!Array.isArray(parsed))
			throw new Error(`The arguments of ${name}() are not a list.`);

		args = parsed;
	}

	if (name === 'describe_tool') {
		const wanted = args[0];

		if (typeof wanted !== 'string')
			throw new TypeError(
				'describe_tool(name) expects a tool name string.',
			);

		const tool = script_view(tools).find(
			(candidate) => candidate.name === wanted,
		);

		return tool === undefined
			? undefined
			: JSON.stringify(render_tool_sample(tool));
	}

	if (name === 'search_tools') {
		const query = args[0];
		const limit = args[1];

		if (typeof query !== 'string')
			throw new TypeError(
				'search_tools(query) expects a query string.',
			);

		if (limit !== undefined && typeof limit !== 'number')
			throw new TypeError(
				'search_tools(query, limit) expects a number limit.',
			);

		const view = script_view(tools);
		const text = selectTool ? query.trim() : '';

		if (
			text &&
			view.length &&
			(limit === undefined || limit >= 1) &&
			!view.some(
				(tool, i) => tool.name === text || tools[i].name === text,
			)
		)
			return { type: 'search', query, limit };

		return JSON.stringify(search_view(view, query, limit));
	}

	if (name === 'api') return JSON.stringify(api(tools, ...args));

	throw new Error(`There is no global ${name}().`);
}

/** True between a `start` and the `done` that follows its VM's disposal. */
let running = false;

/** The session of the run in flight, once its VM exists. */
let session: (VmSession & { run: number }) | undefined;

/** Results that arrived before the session existed. */
const early: FromHost[] = [];

function post(message: FromWorker): void {
	if (message.type === 'done') {
		running = false;
		session = undefined;
	}

	port!.postMessage(message);
}

function deliver(message: FromHost): void {
	if (message.type === 'start' || !running) return;

	const current = session;

	if (current === undefined || current.run !== message.run) {
		early.push(message);

		return;
	}

	current.deliver(message);
}

async function begin(start: Start): Promise<void> {
	if (running) {
		post({
			type: 'done',
			run: start.run,
			outcome: failure(
				'The sandbox worker was already running a script.',
			),
		});

		return;
	}

	running = true;

	const tools = Array.isArray(start.tools) ? start.tools : [];

	try {
		const options: VmStart = {
			run: start.run,
			code:
				typeof start.code === 'string'
					? start.code
					: String(start.code),
			tools,
			store: start.store ?? {},
			interrupt: new Int32Array(start.interrupt),
			wasm,
		};

		if (start.memoryLimitBytes !== undefined)
			options.memoryLimitBytes = start.memoryLimitBytes;

		const started = await start_vm(options, {
			post,
			respond: (call) => respond(tools, call, !!start.selectTool),
		});

		// The script may already have finished while the VM was being created.
		if (!running) return;

		session = { ...started, run: start.run };

		for (const message of early.splice(0)) deliver(message);
	} catch (error) {
		running = false;
		session = undefined;

		post({
			type: 'done',
			run: start.run,
			outcome: failure(message_of(error)),
		});
	}
}

port.on('message', (message: FromHost) => {
	if (!message || typeof message !== 'object') return;

	if (message.type === 'start') {
		if (typeof message.run !== 'number') return;

		void begin(message);

		return;
	}

	deliver(message);
});

port.postMessage({ type: 'ready' } satisfies FromWorker);
