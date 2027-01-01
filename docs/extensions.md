---
title: Extensions in the terminal app
tags: [extensions, contributing]
---

# Extensions in the terminal app

Extension files and installed packages use the same
[HarnessApi](../packages/domain/src/harness-api/index.ts) and
[registry](../packages/app/src/extensions/registry.ts). The
[build](../apps/terminal/build.ts) publishes the types with
`svarness`. See [Extension API](extension-api.md) for the public types
and [Extension examples](extension-examples.md) for copyable tool
rules.

## Startup and reload

The [terminal](../apps/terminal/src/extensions/index.ts) loads
extensions in live sessions. The offline demo does not load
extensions. The [file loader](../packages/app/src/extensions/load.ts)
checks switches by absolute path for loose files and by scope, package
name and relative path for
[npm entries](installing-extensions.md#install-an-npm-extension). Only
trusted projects supply extensions automatically.

[FileRegistrations](../packages/app/src/extensions/registrations.ts)
collects each file's contributions. The registry publishes those
contributions together when setup succeeds. `UserSlot.info()` passes
[registered skill directories](extension-api.md#ship-skills-with-an-extension)
to [skill discovery](../packages/model/src/context/agent/context.ts).
`session_commands` combines core commands with the registered
commands. The host
[provides /extensions](../apps/terminal/src/extensions/index.ts).
Packages register their own commands when loaded.

Once the terminal is attached and initial setup finishes, the registry
calls `ready` handlers. Later files get `ready` after their own setup.
`/reload` disposes the registry and reopens the session with the saved
switches. When an extension's entry file, or a file it imports by
path, has changed, the
[module URL](../packages/app/src/extensions/module-url.ts) changes and
all of those files load again. Imported packages and CommonJS files
stay loaded until svarness restarts.

## Terminal integration

The [live session](../apps/terminal/src/live-model.ts) connects
settings, conversations and tools. The
[registry](../packages/app/src/extensions/registry.ts) exposes
[session handles](extension-sessions.md#use-the-current-session) and
[child conversations](extension-sessions.md#child-conversations).
Extensions register their own tools and UI and
[share values](extension-api.md#share-values-between-extensions)
without a host registry of feature names.

Extensions describe prompts and use
[composer methods](../apps/terminal/src/extensions/composer.ts). The
terminal
[creates panels](../apps/terminal/src/extensions/extension.ts),
[queues them](../apps/terminal/src/extensions/panel-queue.svelte.ts)
and owns the renderer.

The [tool runner](../packages/model/src/tools/extra.ts) passes the
model’s arguments to `run`. To opt into schema validation, use a
[checked tool](extension-api.md#handle-tools-and-results). Large text
results go to the [context sidecar](context-sidecar.md) after result
hooks run.
