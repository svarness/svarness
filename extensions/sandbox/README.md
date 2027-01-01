# @svarness/sandbox

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/sandbox?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/sandbox)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run agent tools in Docker Cloud or Daytona. Model and provider keys
stay on the host. The provider receives a copy of your repository,
including any secrets in its files or history.

## Install

```sh
svarness install npm:@svarness/sandbox
```

To start agents, also install
[Agents](https://github.com/svarness/svarness/tree/main/extensions/agents#install).

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Provider keys

Run `/sandbox key` and enter the key in the masked prompt. Run
`/sandbox` to check which providers are ready and why others aren't.

## Settings

Open F2 → Extensions → Sandbox. Docker Cloud needs an image. Automatic
image probes can incur charges. See the
[sandbox guide](https://github.com/svarness/svarness/blob/main/docs/sandboxes.md)
to choose an image, limit costs or
[run without internet access](https://github.com/svarness/svarness/blob/main/docs/sandboxes.md#run-a-sandbox-without-internet-access).

## Returned branches

Review the agent's changes on `agents/<name>`. If work doesn't come
back, use
[`/sandbox clean`](https://github.com/svarness/svarness/blob/main/docs/sandboxes.md#clean-up)
from the original workspace before disabling the extension.

## Detached jobs

Use `sandbox_run`, `sandbox_status`, and `sandbox_collect` (or
`/sandbox jobs` and `/sandbox collect <id>`) to run `svarness`
autonomously inside a sandbox with `--max-cost`, Daytona project
secrets, `/sandbox secret` job secrets, and automatic stop on process
exit. See
[Detached autonomous jobs](https://github.com/svarness/svarness/blob/main/docs/sandboxes.md#detached-autonomous-jobs).

## Providers

To register another provider, follow
[Add a sandbox provider](https://github.com/svarness/svarness/blob/main/docs/extension-sessions.md#add-a-sandbox-provider).

## Testing

The
[test provider](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/testing/offline-provider.ts)
runs commands locally without isolation.
[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md).
