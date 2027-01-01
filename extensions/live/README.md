# @svarness/live

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/live?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/live)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Talk to GPT-Live, share your screen and ask a Svarness agent to work
in the current workspace.

## Install

```sh
svarness install npm:@svarness/live
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

Use svarness 0.28.0 or later. Restart the CLI after upgrading. Run
`/live setup` with an OpenAI API key, then `/live` to start a call.
Live API usage is billed separately.

The installer includes [Desktop](https://svarness.com/docs/desktop)
for optional control, which can reach beyond the shared window. See
the [Live guide](https://svarness.com/docs/live) for sharing, voice
settings, delegation and what gets sent.

## Run from a checkout

With workspace dependencies installed, build the extension and its
browser client, then load the entry directly:

```sh
pnpm --filter @svarness/live run build
svarness -e "$PWD/extensions/live/dist/extension.mjs"
```

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
