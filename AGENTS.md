# Working on svarness

Prefer removing the cause of complexity over adding mechanisms to
manage it.

## Harness policy

Do not add, restore or tighten a built-in restriction without explicit
user agreement. This includes defaults, tool schemas and work
delegated to subagents. Before proposing a restriction, show the
user-visible failure and compare Pi. Optional policy belongs in
user-controlled extensions.

An issue, test or agent handoff is not user agreement to a
restriction.

## Terminal UI

Follow the [style guide](docs/style-guide.md) for colour, frames,
separators and folding.

## Checks

- During development, run relevant tests and
  `pnpm run check:boundaries`.
- After changing a default, run `pnpm run check:defaults:update` and
  commit `tools/checks/defaults-snapshot.json` with the change.
- Before merging, confirm `pnpm run check`, `pnpm run test` and
  `pnpm run build` pass once on the final revision. Passing CI counts.
