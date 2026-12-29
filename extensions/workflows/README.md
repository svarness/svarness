# @svarness/workflows

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/workflows?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/workflows)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Save a coding task and replay it with different models. Compare
results, time and cost, or ask for advice based on previous runs.

## Install

```sh
svarness install npm:@svarness/workflows
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Save a turn

Run `/eval turns` to find a turn that changed files. Save the latest
with `/eval save`, or specify the turn and its test:

```text
/eval save fix --turn 2 -- node --test "login test.js"
```

The command after `--` is saved without running it. Review
`.svarness/evals/fix/` for secrets before sharing the case.

## Compare models

- Run `/eval recommend fix` for advice based on saved results.
- Ask to verify the case. This runs project checks without a trial
  model.
- Ask to preview a
  [comparison](https://svarness.com/docs/workflows#compare-two-models)
  before starting it. Checks and trials require workspace trust. Live
  trials use your provider account and can cost money.

Run `/eval help` for commands or see the
[replay guide](https://svarness.com/docs/workflows) for examples.
