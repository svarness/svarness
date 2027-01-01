---
title: Language servers (lsp_* tools)
description:
  The model asks language servers for diagnostics, types, definitions,
  references and symbols, and gets the diagnostics of changed files
  after each turn.
---

# Language servers

The optional LSP extension provides five tools in live sessions, not
in the offline demo. To disable both the tools and the checks after
edits, turn off _LSP_ in [F2 → Extensions](settings.md#extensions) and
run `/reload`.

| Tool                   | Answers                                               |
| ---------------------- | ----------------------------------------------------- |
| `lsp_diagnostics`      | Errors and warnings for one or more files (up to 50). |
| `lsp_hover`            | The type and documentation at a position.             |
| `lsp_definition`       | Where the symbol at a position is defined.            |
| `lsp_references`       | Where it is used.                                     |
| `lsp_document_symbols` | The functions, classes and variables of a file.       |

Positions are a `line` and `character`, both starting at 1. Locations
come back the same way, as `path:line:column`. Paths can be relative
to the workspace (including `../`), absolute or start with `~/`.

## Servers

In a trusted workspace, the extension uses the nearest installed
TypeScript 7 or later for JavaScript and TypeScript files. It looks
from the server root up to the workspace root and runs the project’s
`tsc --lsp --stdio`. A nearer TypeScript 6 installation takes
precedence over a hoisted TypeScript 7 installation and uses the
fallback below.

Otherwise, the extension uses these commands on `PATH`:

| Files                                                 | Command                              |
| ----------------------------------------------------- | ------------------------------------ |
| `.ts` `.tsx` `.mts` `.cts` `.js` `.jsx` `.mjs` `.cjs` | `typescript-language-server --stdio` |
| `.svelte`                                             | `svelteserver --stdio`               |
| `.py`                                                 | `pyright-langserver --stdio`         |
| `.go`                                                 | `gopls serve`                        |
| `.rs`                                                 | `rust-analyzer`                      |

`typescript-language-server` needs a TypeScript installation that
provides `tsserver.js`.

- For workspace files, the server root is the nearest folder with a
  project file (`package.json`, `tsconfig.json`, `svelte.config.js`,
  ...), or the workspace itself. For files outside the workspace,
  svarness uses the workspace as the root. A server starts on first
  use for each language and root. If it exits unexpectedly, the next
  request starts a new server. Reloading or quitting stops all
  servers.
- A server that cannot start is reported once, with how to install it,
  and is not started again that session. Later calls get a short
  "reported earlier" answer.
- A server runs as your account with a short allowlist of your
  environment variables and any `LC_*`.

## A result is clean only when the server says so

`lsp_diagnostics` reports `no diagnostics` only when the server sent
an empty list for the file's current text. Each change of the text
gets a new document version, and diagnostics for an earlier version
are dropped. If nothing arrives within `wait_ms` (default 1500) the
file is reported as `validation incomplete`, counted apart in the
summary, and never treated as a pass.

## After a turn that changed files

When a turn applies changes (`edit_file`, `write_file`), svarness asks
the language servers about changed workspace files that have one.
Files outside the workspace are checked only on request. With
[compact activity](settings.md#appearance), click Diagnostics to see
the per-file report, including in saved sessions. Expanded shows it
inline. The model reads the full report in both modes.

Each path counts once. A server that cannot start has one warning
listing all the files it could not check. If a turn has only
previously reported startup failures, there is no report. Otherwise
those files count as failed too.

Files changed by a shell command are not tracked. A reply with no
changed file that has a server shows nothing.

## How the LSP extension reports diagnostics

- The extension uses the [public API](extension-api.md) to register
  tools, report changed files and stop servers on unload.
- The turn-end hook:
  [packages/core/src/turn/checks.ts](../packages/core/src/turn/checks.ts).
- Transcript display:
  [packages/presentation/src/reply-activity.ts](../packages/presentation/src/reply-activity.ts).
