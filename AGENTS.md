# Working on svarness

Prefer removing the cause of complexity over adding mechanisms to
manage it.

- Implement only what was asked. Do not add speculative edge-case
  handlers, worker threads, caches, migrations, compat shims or new
  packages without asking first.
- If you spot a plausible edge case, mention it in your reply instead
  of silently building for it.
- Test real user-visible behavior; do not multiply tests across
  widths/permutations or mock synthetic OS/binary failure modes.

## Naming

- Use `snake_case` for project-owned functions, variables, parameters,
  properties and methods (`UPPER_SNAKE_CASE` is also fine for
  constants).
- Use `PascalCase` for types, interfaces, classes and Svelte component
  imports (`kebab-case` for file names).
- Keep names required by external libraries, platforms, protocols and
  existing file formats at their boundaries. Use the same spelling for
  a project-owned name across packages.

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
- Before merging, confirm `pnpm run check`, `pnpm run test` and
  `pnpm run build` pass once on the final revision. Passing CI counts.
