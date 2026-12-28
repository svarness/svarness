# @svarness/sandbox

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/sandbox?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/sandbox)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run agent tools in Docker Cloud or Daytona sandboxes while the model
and its credentials stay on your machine. To start agents, also
install the
[Agents extension](https://github.com/svarness/svarness/tree/main/extensions/agents).

## Install

```sh
svarness install npm:@svarness/sandbox
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Returned branches

The sandbox sees the working copy, including uncommitted changes. The
[returned branch](src/hand/back.ts) starts at the commit checked out
when the sandbox opened. Git applies the agent's changes relative to
the starting snapshot, so unrelated local edits stay out of the PR.

The extension [fetches a local Git bundle](src/hand/commits.ts) with
object checks enabled. Commits on the starting history keep their IDs.
When the sandbox started with local edits or without project history,
Git replays each commit on the original checkout commit. Authors,
messages and order survive, but IDs change and signatures cannot carry
over. Uncommitted edits become one additional commit. If the agent
replaces the starting history rather than building on it, only the
final file changes come back.

If those edits conflict, no branch is published. The sandbox stays at
the provider. Resolve the conflicting edits there before retrying with
`/sandbox clean`. Changing your local checkout does not change the
saved starting point.

## Settings

Open F2 → Extensions → Sandbox to choose providers, images, size,
network, allowed sites, concurrency and lifetime. Sandbox user files
defaults to Off. Turning it on sends your skills and instruction files
outside the repository to the provider, including any secrets in them.
The host supplies the file list.

Sandbox probe defaults to On change. At startup and after a provider,
image, schedule or key change, the extension checks which images are
due. Probes can incur charges. Off leaves probing to `/sandbox probe`.
The panel shows each image's result. Left-over sandbox prompt controls
recovery at startup in interactive sessions.

The extension registers
[these fields](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/setup/preferences.ts).
Existing choices carry over.

## Providers

The [entry](src/registration.ts) registers `/sandbox` and offers
Agents a workspace manager with `api.provide('workspace', manager)`.
It turns each remote adapter into file, shell and view operations with
`api.helpers.workspace(adapter)`.

To add a provider alongside
[Docker Cloud and Daytona](src/providers/index.ts), call
`api.provide('sandbox.provider', entry)` during setup. Follow the
[entry contract](src/contracts.ts).
[Sandboxes](src/providers/registered.ts) validates these values and
skips invalid entries and duplicate IDs.

## Provider keys

[Key storage](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/setup/keys.ts)
keeps each provider's key in the host's extension secrets
(`api.secrets`), named by provider id (`daytona`, `docker-cloud`). The
host keeps them in one owner-only file and masks the values in logs.
`/sandbox key` and `/sandbox forget` change only the named provider.
The extension loads the keys into memory at setup and at `ready`, so
status and readiness read them without waiting. It does not read the
older `sandboxes.json` file; enter keys again with `/sandbox key`.
Secret values need at least 8 characters.

## Testing

The tests use temporary Git repositories, mocked HTTP and a
[local provider](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/testing/offline-provider.ts)
that does not isolate commands. Use `/sandbox` with an empty
configuration to check provider status. Image probes with real keys
can incur provider charges. See
[Sandboxes](https://github.com/svarness/svarness/blob/main/docs/sandboxes.md).

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
