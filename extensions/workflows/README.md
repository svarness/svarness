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

## Preview the offline comparison

`/eval compare preview 2` lists 16 attempts: two repetitions of two
cases with four setups. It starts no agents, rooms or model calls.
These scripts check delivery and measurement, not whether one team
performs better on real tasks. They do not change serial replays or
save a skill.

- Solo: one agent writes both files.
- Flat: two agents each get a direct assignment.
- Shared: the same split uses room assignments. A changed decision
  affects the API task directly and the docs task through the API
  task.
- Hierarchy: two leads each delegate to a private worker named
  `worker`.

### Run with a scripted fixture

The
[entry point](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/extension.ts)
exports `preview_comparison(attempts)` and
`compare_offline({ attempts, signal, open })`. Both default to one
attempt per case and setup. The caller supplies isolated scripted
teams for integration tests. The fixture implements `ScriptedSession`,
not the CLI’s `ExtensionSession`.

1. [The runner](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/comparison.ts)
   calls `open` for each attempt with `pattern`, `case_name`,
   one-based `attempt`, `expected` and the abort `signal`. Return a
   fresh `session`, `check()` and `close()`. Start with empty
   `api.txt` and `docs.txt`. Keep the scripted model, thinking and
   slot budget the same. Close the session and discard its workspace
   and room before the next attempt.
2. [Dispatch](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/attempt.ts)
   uses the fixture’s `agents` and `call_tool` methods. Agents start
   with `ready`, or
   `ready: delegate writes to a private worker named worker` for
   leads. Handle `write both v1`, `write api.txt v1` and
   `write docs.txt v1`. In the revision case, apply `revision v2`
   after the first writes. Shared assignments and revisions arrive
   through Collaboration notices, not direct fallback messages.
3. Return `passed` from `check()` after comparing both files exactly
   with `expected` (`v1` for split, `v2` for revision). Include `work`
   rows with `actor`, `unit` (filename), `revision`, `start_ms` and
   `end_ms` on the same clock. Actors are `solo`, `api` and `docs`, or
   `api/worker` and `docs/worker`. Missing routing evidence cannot
   verify a pass. Mark independent reviews with `review: true`.

[Results](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/metrics.ts)
include individual `runs`, per-case and setup `summaries`, and display
`text`. Elapsed time includes setup, checks and teardown. Overlap
requires intersecting work intervals from different actors. Repeated
implementation of the same file at the same revision counts as
duplication. Reviews and new revisions do not count.

Report available slots as `concurrency` and user interventions as
`interventions`. Coordinator calls count spawn, send, wait and room
tool requests. Supply nested calls separately as `worker_requests`.
Supply `cost_usd` once per attempt, including failures, only if the
full cost is known. Cost per pass divides total cost by passes. Omit
missing measurements instead of substituting zero.

## Replay tools

[Workflows](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/extension.ts)
registers `/eval`,
[`workflow_advice`](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/advice.ts)
for saved comparisons and workspace history, and
[`workflow`](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/tool.ts)
for replays. Advice never starts a trial.

Ask to inspect earlier turns, capture a case or preview a comparison
without running checks. Verification runs project checks without a
trial model. Only `run` makes paid model calls. The tool description
tells the model to run trials only when you ask.

[The replay tool](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/replay.ts)
requests workspace trust before checks or trials. Calls from other
commands can only inspect, preview or verify. The extension loads the
[evaluation library](https://github.com/svarness/svarness/blob/main/packages/eval/src/library/index.ts)
shipped with the CLI, resolving it relative to `api.runtime_url`.

## Save a turn

Run `/eval turns` to list masked previews of turns with retained
edits. Save the latest eligible turn with `/eval save`, or choose one
by number:

```text
/eval save fix --turn 2 -- node --test "login test.js"
```

[Workflows](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/capture.ts)
selects the optional name, turn number and check from the original
command tokens. After `--`, quotes group words and preserve empty
arguments and literal backslashes. No shell runs. The
[save handler](src/save.ts) selects a turn from `session.turns()` and
passes its `session.export_turn(turn)` handle to the evaluation
library. The library writes the case under `.svarness/evals/` without
running the check. Review the files before sharing or running them.

Run `/eval help` to check the command without running a trial. See
[Workflows](https://github.com/svarness/svarness/blob/main/docs/workflows.md)
for replay examples.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
