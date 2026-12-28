# @svarness/ask-user-tool

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/ask-user-tool?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/ask-user-tool)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Let the model ask you to choose between options in the terminal.
Answer one question or review several together. You can dismiss the
form and continue the conversation.

## Install

```sh
svarness install npm:@svarness/ask-user-tool
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Questions

The
[entry](https://github.com/svarness/svarness/blob/main/extensions/ask-user/src/extension.ts)
registers `ask_user` in interactive sessions. It uses
`api.helpers.form` for validation and review labels and
`api.ui(signal).form` for the
[question panel](https://github.com/svarness/svarness/blob/main/docs/ask-user.md).

## Offline check

After building, use the
[scripted provider](https://github.com/svarness/svarness/blob/main/extensions/ask-user/test/provider.ts)
from this folder. The first run offers one question. Choose `core` and
check for `The user chose: core.` Quit before the print run, which
expects `No model question tool.`

```sh
(
  scratch=$(mktemp -d)
  export HOME="$scratch" XDG_CONFIG_HOME="$scratch/config"
  export SVARNESS_DB_PATH="$scratch/state.db" DEEPSEEK_API_KEY=offline
  export NODE_OPTIONS="--import=$PWD/test/provider.ts"
  cli="$PWD/node_modules/.bin/svarness"
  entry="$PWD/dist/extension.mjs"
  cd "$scratch"
  EXPECT_ASK=on "$cli" --model deepseek/deepseek-flash -e "$entry" check
  EXPECT_ASK=off "$cli" --model deepseek/deepseek-flash -e "$entry" --print check
)
```

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
