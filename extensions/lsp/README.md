# @svarness/lsp

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/lsp?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/lsp)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Give svarness code navigation and diagnostics from your installed
language servers. The model can look up definitions, references and
symbols, and check files after edits.

## Install

```sh
svarness install npm:@svarness/lsp
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Language servers

The
[entry](https://github.com/svarness/svarness/blob/main/extensions/lsp/src/extension.ts)
registers navigation and diagnostics tools, checks changed files and
stops servers on disposal. The
[report](https://github.com/svarness/svarness/blob/main/extensions/lsp/src/report.ts)
counts files with diagnostics, clean files, failed checks and
incomplete checks separately. It sends the summary, literal details
and warnings to `api.helpers.change_report`. See
[LSP](https://github.com/svarness/svarness/blob/main/docs/lsp.md) for
server setup.

After building, `npm test` runs unit tests and an
[offline CLI test](https://github.com/svarness/svarness/blob/main/extensions/lsp/test/cli.ts)
with a
[scripted provider](https://github.com/svarness/svarness/blob/main/extensions/lsp/test/provider.ts)
and
[fake language server](https://github.com/svarness/svarness/blob/main/extensions/lsp/test/fake-server.ts).
It checks the CLI without LSP, with the built entry, and after
disabling and re-enabling it.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
