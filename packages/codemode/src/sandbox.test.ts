import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import type { Result, Tool } from './index.ts';
import { Sandbox } from './index.ts';

type Passed = Extract<Result, { ok: true }>;

type Failed = Extract<Result, { ok: false }>;

const delay = (ms: number) =>
	new Promise<void>((resolve) => setTimeout(resolve, ms));

function tool(
	name: string,
	execute: Tool['execute'],
	script_path?: string,
): Tool {
	const tool: Tool = { name, description: `${name} tool`, execute };

	if (script_path !== undefined) tool.script_path = script_path;

	return tool;
}

/** The run that had to succeed, or a failure naming what came back. */
function passed(result: Result): Passed {
	if (result.ok) return result;

	assert.fail(`${result.error.kind}: ${result.error.message}`);
}

/** The run that had to fail, or the value that came back instead. */
function failed(result: Result): Failed {
	if (!result.ok) return result;

	assert.fail(
		`Expected a failure, got ${JSON.stringify(result.value)}.`,
	);
}

/** Fail loudly instead of hanging the whole test file. */
function deadline(ms: number, message: string) {
	let timer: ReturnType<typeof setTimeout> | undefined;

	const expired = new Promise<never>((_, reject) => {
		timer = setTimeout(() => reject(new Error(message)), ms);
	});

	return {
		race: <T>(promise: Promise<T>) =>
			Promise.race([promise, expired]),
		done: () => clearTimeout(timer),
	};
}

void test('only the dotted path is callable and discoverable', async () => {
	const sandbox = new Sandbox();
	const calls: string[] = [];

	try {
		const result = passed(
			await sandbox.execute(
				`
				const files = await tools.workspace.list({});
				const names = ALL_TOOLS.map(tool => tool.name);
				const hits = (await search_tools('workspace.list')).map(tool => tool.name);
				return [files, names, hits, await describe_tool('list'),
					await describe_tool('workspace.list'), Object.isFrozen(tools.workspace)];`,
				{
					tools: [
						tool(
							'list',
							() => {
								calls.push('list');

								return 'entries';
							},
							'workspace.list',
						),
					],
				},
			),
		);

		assert.deepEqual(result.value, [
			'entries',
			['workspace.list'],
			['workspace.list'],
			null,
			'list tool\ntools.workspace.list(args: unknown): Promise<unknown>',
			true,
		]);

		const old = failed(
			await sandbox.execute('return tools.list()', {
				tools: [
					tool('list', () => calls.push('again'), 'workspace.list'),
				],
			}),
		);

		assert.equal(old.error.kind, 'script');
		assert.deepEqual(calls, ['list']);
	} finally {
		await sandbox.close();
	}
});

void test('search_tools promotes or inserts one visible path before limiting', async (t) => {
	const sandbox = new Sandbox();
	t.after(() => sandbox.close());
	const script = `const names = async (...args) => (await search_tools(...args)).map(t => t.name);
		return Promise.all([names('workspace'), names('read tool', 1),
			names('save'), tools.extensions.search_tools()]);`;
	const result = passed(
		await sandbox.execute(script, {
			tools: [
				tool('read', () => {}, 'workspace.read'),
				tool('write', () => {}, 'workspace.write'),
				tool('search_tools', () => 'real tool'),
			],
			selectTool: async (query, view) =>
				query === 'save' ? view[2].name : view[1].name,
		}),
	);

	assert.deepEqual(result.value, [
		['workspace.write', 'workspace.read'],
		['workspace.write'],
		['extensions.search_tools'],
		'real tool',
	]);
	assert.equal(result.metrics.calls, 1);
});

void test('only eligible queries reach selection and failures keep local results', async (t) => {
	const sandbox = new Sandbox({ idleMs: Infinity });
	t.after(() => sandbox.close());
	const tools = [tool('read', () => {}, 'workspace.read')];
	const queries: string[] = [];
	const selectTool = async (query: string) => {
		queries.push(query);
		if (query === 'workspace') throw new Error('host detail');
		return query === 'tool' ? 'hidden.tool' : undefined;
	};
	const script = `return Promise.all([
		search_tools(' '), search_tools('workspace.read'), search_tools('read'),
		search_tools('files', 0), search_tools('files', 'one').catch(e => e.message),
		api('workspace'), describe_tool('workspace.read'), ALL_TOOLS,
		search_tools('workspace'), search_tools('tool'), search_tools('read tool')]);`;
	const local = passed(await sandbox.execute(script, { tools }));
	const selected = passed(
		await sandbox.execute(script, { tools, selectTool }),
	);

	assert.deepEqual(selected.value, local.value);
	assert.equal(selected.metrics.failures, 0);
	passed(
		await sandbox.execute(`return search_tools('files')`, {
			selectTool,
		}),
	);
	assert.deepEqual(queries, ['workspace', 'tool', 'read tool']);
});

void test('a non-JSON search result rejects in the script, not the host', async (t) => {
	const sandbox = new Sandbox();
	t.after(() => sandbox.close());
	const script = `return search_tools('workspace').catch(e => e.message)`;
	const read = tool('read', () => {}, 'workspace.read');
	read.inputSchema = { default: 1n };
	const result = passed(
		await sandbox.execute(script, {
			tools: [read],
			selectTool: async () => 'workspace.read',
		}),
	);

	assert.match(String(result.value), /BigInt/);
});

void test('cancelling a search aborts host selection', async (t) => {
	const sandbox = new Sandbox();
	t.after(() => sandbox.close());
	const stop = new AbortController();
	let selection: AbortSignal | undefined;
	const result = failed(
		await sandbox.execute(`return search_tools('files')`, {
			tools: [tool('read', () => {}, 'workspace.read')],
			signal: stop.signal,
			selectTool: async (_query, _tools, signal) => {
				selection = signal;
				stop.abort();
				return 'workspace.read';
			},
		}),
	);

	assert.equal(result.error.kind, 'cancelled');
	assert.ok(selection?.aborted);
});

void test('a registered name cannot shadow a namespace or another extension key', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`return [await tools.extensions.workspace(), await tools.workspace.list(),
					await tools.extensions['a-b'](), await tools.extensions.a_b()]`,
				{
					tools: [
						tool('workspace', () => 1),
						tool('list', () => 2, 'workspace.list'),
						tool('a-b', () => 3),
						tool('a_b', () => 4),
					],
				},
			),
		);

		assert.deepEqual(result.value, [1, 2, 3, 4]);
	} finally {
		await sandbox.close();
	}
});

void test('conflicting paths stay separate under extensions', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`return [Object.keys(tools), await tools.extensions.a_list(),
					await tools.extensions.b_list()]`,
				{
					tools: [
						tool('a_list', () => 1, 'workspace.list'),
						tool('b_list', () => 2, 'workspace.list'),
					],
				},
			),
		);

		assert.deepEqual(result.value, [['extensions'], 1, 2]);
	} finally {
		await sandbox.close();
	}
});

void test('a typo in a namespace names the member that exists', async () => {
	const sandbox = new Sandbox();
	const calls: string[] = [];

	try {
		const result = failed(
			await sandbox.execute(
				`await tools.workspace.list({});
				return await tools.workspace.lst({});`,
				{
					tools: [
						tool(
							'workspace_list',
							() => {
								calls.push('list');

								return 'entries';
							},
							'workspace.list',
						),
					],
				},
			),
		);

		assert.equal(result.error.kind, 'script');
		assert.match(
			result.error.message,
			/tools\.workspace\.lst does not exist\. Did you mean tools\.workspace\.list\?/,
		);

		// The typo threw before it could reach a tool; the correct member ran once.
		assert.deepEqual(calls, ['list']);
	} finally {
		await sandbox.close();
	}
});

void test('a path that is another path prefix stays unexposed in both places', async () => {
	const sandbox = new Sandbox();

	const registered = [
		tool('short', () => 'short', 'a.b'),
		tool('long', () => 'long', 'a.b.c'),
	];

	try {
		const fallback = passed(
			await sandbox.execute(
				'return [await tools.extensions.short(), await tools.extensions.long(), (await api()).includes("tools.a")];',
				{ tools: registered },
			),
		);

		assert.deepEqual(fallback.value, ['short', 'long', false]);

		const dotted = failed(
			await sandbox.execute('return await tools.a.b({});', {
				tools: registered,
			}),
		);

		assert.equal(dotted.error.kind, 'script');
		assert.match(dotted.error.message, /tools\.a does not exist/);
	} finally {
		await sandbox.close();
	}
});

void test('runs a script on a cold worker and reports its metrics', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(await sandbox.execute('return 42;'));

		assert.equal(result.value, 42);
		assert.deepEqual(result.output, []);
		assert.equal(result.metrics.reused, false);
		assert.equal(result.metrics.calls, 0);
		assert.ok(result.metrics.startupMs >= 0);
		assert.ok(result.metrics.elapsedMs >= 0);
	} finally {
		await sandbox.close();
	}
});

void test('terminates the worker after each run by default', async () => {
	const sandbox = new Sandbox();

	try {
		passed(await sandbox.execute('return 1;'));
		assert.equal(sandbox.size, 0);

		const warm = passed(await sandbox.execute('return 2;'));

		assert.equal(warm.metrics.reused, false);
		assert.ok(warm.metrics.startupMs > 0);
	} finally {
		await sandbox.close();
	}
});

void test('keeps and reuses a warm worker when idleMs is Infinity', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });

	try {
		const cold = passed(await sandbox.execute('return 1;'));

		assert.equal(cold.metrics.reused, false);
		assert.equal(sandbox.size, 1);
		assert.equal(sandbox.busy, 0);

		const warm = passed(await sandbox.execute('return 2;'));

		assert.equal(warm.metrics.reused, true);
		assert.equal(warm.metrics.startupMs, 0);
		assert.equal(sandbox.size, 1);
	} finally {
		await sandbox.close();

		assert.equal(sandbox.size, 0);
	}
});

void test('retires an idle worker after idleMs', async () => {
	const sandbox = new Sandbox({ idleMs: 20 });

	try {
		passed(await sandbox.execute('return 1;'));

		assert.equal(sandbox.size, 1);

		await delay(60);

		assert.equal(sandbox.size, 0);
	} finally {
		await sandbox.close();
	}
});

void test('queues runs beyond maxWorkers and counts the wait', async () => {
	const sandbox = new Sandbox({ maxWorkers: 1, idleMs: Infinity });
	const seen: number[] = [];

	const slow = sandbox.execute(
		'await tools.extensions.hold(); return 1;',
		{
			tools: [
				tool('hold', async () => {
					seen.push(sandbox.busy);
					await delay(60);

					return 'held';
				}),
			],
		},
	);

	const queued = sandbox.execute('return 2;');

	assert.equal(sandbox.size, 1);
	assert.equal(sandbox.busy, 1);

	const [first, second] = await Promise.all([slow, queued]);

	passed(first);

	const waited = passed(second);

	assert.deepEqual(seen, [1]);
	assert.equal(waited.metrics.reused, true);
	assert.ok(waited.metrics.queueMs > 0);
	assert.equal(sandbox.size, 1);

	await sandbox.close();
});

void test('passes tool arguments and returns JSON results to the script', async () => {
	const sandbox = new Sandbox();
	const calls: unknown[] = [];

	try {
		const result = passed(
			await sandbox.execute(
				`const a = await tools.extensions.echo({ path: 'README.md' });
			const b = await tools.extensions.count({});
			return { a, b };`,
				{
					tools: [
						tool('echo', (args) => {
							calls.push(args);

							return args;
						}),
						tool('count', () => 7),
					],
				},
			),
		);

		assert.deepEqual(result.value, {
			a: { path: 'README.md' },
			b: 7,
		});
		assert.deepEqual(calls, [{ path: 'README.md' }]);
		assert.equal(result.metrics.calls, 2);
		assert.equal(result.metrics.failures, 0);
		assert.ok(result.metrics.toolMs >= 0);
		assert.ok(result.metrics.inputBytes > 0);
		assert.ok(result.metrics.outputBytes > 0);
	} finally {
		await sandbox.close();
	}
});

void test('matches concurrent tool results to the calls that asked for them', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`const both = await Promise.all([tools.extensions.slow(), tools.extensions.fast()]);
			return both;`,
				{
					tools: [
						tool('slow', async () => {
							await delay(40);

							return 'slow-value';
						}),
						tool('fast', () => 'fast-value'),
					],
				},
			),
		);

		assert.deepEqual(result.value, ['slow-value', 'fast-value']);
		assert.equal(result.metrics.calls, 2);
	} finally {
		await sandbox.close();
	}
});

void test('an unknown tool is reported to the script, not to the host', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`try { await tools.extensions.missing({}); }
			catch (error) { return String(error.message); }`,
				{ tools: [tool('known', () => 'ok')] },
			),
		);

		assert.match(String(result.value), /tools\.extensions\.missing/);
		// The guest refuses the name itself, so nothing reaches the host.
		assert.equal(result.metrics.calls, 0);
		assert.equal(result.metrics.failures, 0);
	} finally {
		await sandbox.close();
	}
});

void test('two tools with the same name are refused', async () => {
	const sandbox = new Sandbox();

	try {
		await assert.rejects(
			sandbox.execute('return 1;', {
				tools: [tool('read', () => 1), tool('read', () => 2)],
			}),
			/Duplicate tool name: "read"/,
		);
		assert.equal(sandbox.size, 0);
	} finally {
		await sandbox.close();
	}
});

void test('a throwing tool hands its message to the script', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`try { await tools.extensions.read({}); }
			catch (error) { return error.message; }`,
				{
					tools: [
						tool('read', () => {
							throw new Error('Expected path to be a string.');
						}),
					],
				},
			),
		);

		assert.equal(result.value, 'Expected path to be a string.');
		assert.equal(result.metrics.failures, 1);
	} finally {
		await sandbox.close();
	}
});

void test('reports a script failure with kind, message and output so far', async () => {
	const sandbox = new Sandbox();

	try {
		const result = failed(
			await sandbox.execute(
				`text('before');
			throw new Error('boom');`,
			),
		);

		assert.equal(result.error.kind, 'script');
		assert.equal(result.error.message, 'boom');
		assert.deepEqual(result.output, [
			{ type: 'text', text: 'before' },
		]);
		assert.ok(result.metrics.outputBytes > 0);
		assert.equal(sandbox.size, 0);
	} finally {
		await sandbox.close();
	}
});

void test('aborting the signal cancels the run and stops the worker', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });
	const stop = new AbortController();
	let reached: () => void = () => {};

	// The run has started once a tool call has reached the host: aborting after
	// that exercises the running case rather than a slow worker start.
	const began = new Promise<void>((resolve) => {
		reached = resolve;
	});

	try {
		const running = sandbox.execute(
			`await tools.extensions.started();
			while (true) {}`,
			{
				signal: stop.signal,
				tools: [
					tool('started', () => {
						reached();
					}),
				],
			},
		);

		await began;
		stop.abort();

		const result = failed(await running);

		assert.equal(result.error.kind, 'cancelled');
		assert.equal(result.metrics.calls, 1);
		assert.equal(sandbox.size, 0);
		assert.equal(sandbox.busy, 0);
	} finally {
		await sandbox.close();
	}
});

void test('a run cancelled before its worker is ready leaves the worker idle', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });
	const stop = new AbortController();

	try {
		const running = sandbox.execute('return 1;', {
			signal: stop.signal,
		});

		stop.abort();

		const result = failed(await running);

		assert.equal(result.error.kind, 'cancelled');
		assert.equal(result.metrics.elapsedMs, 0);
		assert.equal(sandbox.busy, 0);
		assert.equal(sandbox.size, 1);
	} finally {
		await sandbox.close();
	}
});

void test('timeoutMs stops a runaway script', async () => {
	const sandbox = new Sandbox();

	try {
		const result = failed(
			await sandbox.execute('while (true) {}', { timeoutMs: 30 }),
		);

		assert.equal(result.error.kind, 'timeout');
		assert.match(result.error.message, /30/);
		assert.equal(sandbox.size, 0);
	} finally {
		await sandbox.close();
	}
});

void test('aborts tool calls still running when the script ends', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });
	let aborted = false;
	let release: (() => void) | undefined;

	try {
		passed(
			await sandbox.execute(
				`await Promise.race([tools.extensions.slow(), Promise.resolve('done')]);`,
				{
					tools: [
						tool(
							'slow',
							(_args, { signal }) =>
								new Promise<string>((resolve) => {
									release = () => resolve('released');

									signal.addEventListener(
										'abort',
										() => {
											aborted = true;
											resolve('aborted');
										},
										{ once: true },
									);
								}),
						),
					],
				},
			),
		);

		assert.equal(aborted, true);
		assert.equal(sandbox.size, 1);
	} finally {
		release?.();
		await sandbox.close();
	}
});

void test('closing fails the running script, queued runs and later runs', async () => {
	const sandbox = new Sandbox({ maxWorkers: 1, idleMs: Infinity });

	const running = sandbox.execute('while (true) {}');
	const queued = sandbox.execute('return 2;');

	await delay(30);
	await sandbox.close();

	const [first, second] = await Promise.all([running, queued]);

	assert.equal(failed(first).error.kind, 'cancelled');
	assert.equal(failed(second).error.kind, 'cancelled');
	assert.equal(sandbox.size, 0);

	const after = failed(await sandbox.execute('return 3;'));

	assert.equal(after.error.kind, 'sandbox');
});

void test('a queued run cancelled before it starts never reaches the worker', async () => {
	const sandbox = new Sandbox({ maxWorkers: 1, idleMs: Infinity });
	const stop = new AbortController();

	try {
		const first = sandbox.execute(
			'await tools.extensions.hold(); return 1;',
			{
				tools: [
					tool('hold', async () => {
						await delay(60);

						return 'held';
					}),
				],
			},
		);

		const second = sandbox.execute('return 2;', {
			signal: stop.signal,
		});

		await delay(10);
		stop.abort();

		const result = failed(await second);

		assert.equal(result.error.kind, 'cancelled');
		assert.equal(result.metrics.elapsedMs, 0);
		passed(await first);
		assert.equal(sandbox.size, 1);
	} finally {
		await sandbox.close();
	}
});

void test('each run can only call the tools it was given', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });
	const seen: string[] = [];

	try {
		passed(
			await sandbox.execute(
				'return await tools.extensions.first();',
				{
					tools: [
						tool('first', () => {
							seen.push('first');

							return 'one';
						}),
					],
				},
			),
		);

		const result = passed(
			await sandbox.execute(
				`try { return await tools.extensions.first(); }
			catch (error) { return error.message; }`,
				{ tools: [tool('second', () => 'two')] },
			),
		);

		assert.match(String(result.value), /first/);
		assert.deepEqual(seen, ['first']);
		assert.equal(result.metrics.calls, 0);
	} finally {
		await sandbox.close();
	}
});

void test('passes store values in and returns what the script stored', async () => {
	const sandbox = new Sandbox();

	try {
		const result = passed(
			await sandbox.execute(
				`store('seen', 1);
			return { before: load('kept'), after: load('seen') };`,
				{ store: { kept: 'value' } },
			),
		);

		assert.deepEqual(result.value, { before: 'value', after: 1 });
		assert.deepEqual(result.storeWrites.set, { seen: 1 });
	} finally {
		await sandbox.close();
	}
});

void test('a queued run starts after a timed out worker is gone', async () => {
	const sandbox = new Sandbox({ maxWorkers: 1, idleMs: Infinity });
	const watch = deadline(3000, 'the queued run never started');

	try {
		const runaway = sandbox.execute('while (true) {}', {
			timeoutMs: 40,
		});

		const queued = sandbox.execute('return 2;');

		const [first, second] = await watch.race(
			Promise.all([runaway, queued]),
		);

		assert.equal(failed(first).error.kind, 'timeout');

		const next = passed(second);

		assert.equal(next.metrics.reused, false);
		assert.ok(next.metrics.queueMs > 0);
		assert.equal(sandbox.size, 1);
	} finally {
		watch.done();
		await sandbox.close();
	}
});

void test('never holds more threads than maxWorkers while one is terminating', async () => {
	const sandbox = new Sandbox({ maxWorkers: 1, idleMs: Infinity });
	const stop = new AbortController();
	let peak = 0;

	const watch = setInterval(() => {
		peak = Math.max(peak, sandbox.size);
	}, 1);

	try {
		const runaway = sandbox.execute('while (true) {}', {
			signal: stop.signal,
		});

		await delay(20);
		stop.abort();

		const next = sandbox.execute('return 2;');
		const [first, second] = await Promise.all([runaway, next]);

		assert.equal(failed(first).error.kind, 'cancelled');
		passed(second);
		assert.equal(peak, 1);
	} finally {
		clearInterval(watch);
		await sandbox.close();
	}
});

void test('closing while a worker starts fails the run instead of hanging', async () => {
	const sandbox = new Sandbox({ idleMs: Infinity });

	const pending = sandbox.execute('return 1;');

	await sandbox.close();

	const result = failed(await pending);

	assert.equal(result.error.kind, 'cancelled');
	assert.match(result.error.message, /closed/);
	assert.equal(sandbox.size, 0);
});

void test('an idle sandbox does not keep Node alive', async () => {
	const entry = new URL('./index.ts', import.meta.url).href;
	const dir = await mkdtemp(join(tmpdir(), 'codemode-idle-'));
	const script = join(dir, 'idle.mjs');

	await writeFile(
		script,
		`import { Sandbox } from ${JSON.stringify(entry)};
		const sandbox = new Sandbox({ idleMs: Infinity });
		const result = await sandbox.execute('return 1;');
		if (!result.ok) throw new Error(result.error.message);
		process.stdout.write('idle');
		`,
	);

	const child = spawn(process.execPath, [script], {
		stdio: ['ignore', 'pipe', 'pipe'],
	});

	let stdout = '';
	let stderr = '';

	child.stdout.on('data', (chunk: Buffer) => {
		stdout += chunk;
	});
	child.stderr.on('data', (chunk: Buffer) => {
		stderr += chunk;
	});

	const watch = deadline(
		10_000,
		'an idle worker thread kept the child process alive',
	);

	try {
		const code = await watch.race(
			new Promise<number | null>((resolve) =>
				child.on('close', resolve),
			),
		);

		assert.equal(code, 0, stderr);
		assert.equal(stdout, 'idle');
	} finally {
		watch.done();
		child.kill();
		await rm(dir, { recursive: true, force: true });
	}
});
