# @svarness/codemode

[![built with TypeScript](https://img.shields.io/badge/built%20with-TypeScript-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![tested with Node.js](https://img.shields.io/badge/tested%20with-Node.js-5FA04E?logo=nodedotjs&logoColor=white)](https://nodejs.org/api/test.html)
[![npm version](https://img.shields.io/npm/v/@svarness/codemode?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/codemode)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run model-written JavaScript against tools you provide on Node.js
22.19 or later. Each script gets a fresh QuickJS WebAssembly instance.
You can reuse worker threads between runs. The package does not
require the Svarness CLI.

## Install

```sh
npm install @svarness/codemode
```

## Run a script

Save this example as `issues.mjs` and run `node issues.mjs`:

```js
import { Sandbox } from '@svarness/codemode';

const sandbox = new Sandbox({ maxWorkers: 2, idleMs: 10_000 });
try {
	const result = await sandbox.execute(
		`const rows = await tools.extensions.issues();
     return rows.filter(row => row.open).map(row => row.title)`,
		{
			timeoutMs: 5_000,
			tools: [
				{
					name: 'issues',
					description: 'List open and closed issues.',
					execute: async () => [
						{ title: 'Package smoke test', open: true },
					],
				},
			],
		},
	);
	console.log(result.ok ? result.value : result.error.message);
	console.log(result.metrics);
} finally {
	await sandbox.close();
}
```

## Script interface

- `tools.extensions.name(args)` transfers JSON values. A rejected host
  call becomes a rejected promise in the script. `text(value)`,
  `console.log`, `image(dataURL)` append to `result.output`. `return`
  supplies `result.value`; `exit()` ends the run.
- `await gather(tools.workspace.read, inputs)` runs independent calls
  concurrently. The result contains one `{ ok: true, value }` or
  `{ ok: false, error }` per input, in input order. One rejection does
  not discard the other results.
- Each tool has one script path. Set `script_path: 'workspace.read'`
  to use `tools.workspace.read` instead of `tools.extensions.read`.
  Absent or conflicting paths use the default under
  `tools.extensions`.
- `ALL_TOOLS` lists names and descriptions. Use
  `await search_tools('query')`, `await api('@group')` and
  `await describe_tool('workspace.read')` for discovery. The host
  exports `search_tools`, `api` and `render_tool_sample`. Schemas
  describe a tool; the host is responsible for validating inputs and
  results.
- Pass `async selectTool(query, tools, signal)` to `execute` to put
  one visible `tool.name` first in script `search_tools` results,
  before applying the limit. Empty queries and exact paths or
  registered names skip selection. An unknown name, `undefined` or an
  error leaves the normal results unchanged. The exported
  `search_tools` stays lexical.
- `store(key, value)` and `load(key)` operate on a per-run copy.
  Supply `store` in the execution options. After success, apply
  `result.storeWrites.set` and `result.storeWrites.delete` to your own
  session store. `store(key, undefined)` deletes a key. No writes
  commit automatically. Host tool side effects are not rolled back.
- For a failed execution, use `format_error(result.error, code)` to
  print the script line and column when present. Tool callbacks live
  on the host and receive an abort signal as their second argument's
  `signal` field. Honour it before side effects; cancellation cannot
  undo a completed write.

## Runtime and measurements

`maxWorkers` defaults to two. Workers start on demand. `idleMs`
defaults to zero; a finite positive value keeps a worker available
temporarily, and `Infinity` retains it until shutdown. Idle workers
are unreferenced. Call `close()` to release resources explicitly.

`execute` has no deadline by default. The example's `timeoutMs` starts
when the worker is ready, not while the script waits in the queue. It
includes time spent waiting for host tools. To cancel a script even
while queued, pass `signal: AbortSignal.timeout(5_000)` instead. Check
`result.error.kind` on failure: the signal produces `cancelled`,
whereas `timeoutMs` produces `timeout`.

`memoryLimitBytes` sets a QuickJS heap budget. It does not cap the
Node process, host tools or message copies.

`result.metrics` records queue, startup and elapsed time in
milliseconds, worker reuse, nested calls, failures, aggregate tool
time and data volumes. Concurrent tool durations overlap. Byte counts
are not a tokenizer or a billing estimate.

The guest does not receive Node's `process`, module loader or direct
network access. A tool that runs shell commands or writes files grants
those powers to the script. Use only the tool capabilities appropriate
to the caller. A worker is not an OS process boundary. The runtime has
not had an independent security audit.

## Build and test

The workspace runs the TypeScript sources directly, including the
worker. Run `pnpm --filter @svarness/codemode test` without a build.
Pack with `pnpm --filter @svarness/codemode pack`. The ESM
distribution includes the worker entry and declarations;
`quickjs-wasi` supplies the WASM binary. The Svarness CLI bundles the
worker as a separate entry next to the runtime. Other hosts can keep
the package external.
