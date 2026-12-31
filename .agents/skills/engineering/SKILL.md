---
name: engineering
# prettier-ignore
description: Use when implementing, fixing, reviewing, testing, documenting or auditing svarness code, Svelte effects or extensions.
---

# Solve the requested problem

Start with what the user wants to do. Trace the behaviour to the code
that decides it. Before adding a workaround, check whether removing a
mistaken assumption solves the problem.

## Ownership and boundaries

- Reuse the existing decision and keep it with its owner. Equal values
  alone do not mean two rules are the same. Use `packages/domain` for
  shared contracts/limits and `packages/domain/src/rules` for shared
  pure decisions. Share facts between the terminal and dashboard, not
  necessarily wording or controls.
- When exposing an existing tool, preserve the actions users can
  combine in one request. Follow the
  [harness policy](../../../AGENTS.md#harness-policy). Before
  inventing new harness behaviour, compare Pi in `../my-pi`. Use slash
  commands with Tab completion for features and F2 for settings;
  prefer queueing input to blocking it while the model works.

## Extensions

1. Prefer implementing extension behaviour with the
   [public API](../../../docs/extension-api.md), keeping commands,
   defaults, policy, docs and tests inside the extension package so
   the host still works without it.
2. If the host API falls short, land the minimal host capability in a
   separate PR without branching on an extension name or command. Pass
   data, not private services.
3. Verify `pnpm run check:boundaries` with both trees present and
   `node tools/checks/extension/ci.ts extensions <tarball-directory>`
   against a packed CLI. Each extension supplies `check:api`, `build`
   and `test` (see [CI](../../../.github/workflows/ci.yml)).
4. For local extension development, build in `extensions/<folder>`
   with `npm run build` (or `-- --watch`). Link by folder name (not
   npm name) into
   `${XDG_CONFIG_HOME:-$HOME/.config}/svarness/extensions/<folder>`
   only when absent; never overwrite an existing copy or link. Run
   `/reload` for extension-only edits or restart the CLI for host
   edits.

## Svelte `$effect`

An `$effect` is only for synchronising Svelte state with an external
system Svelte does not track (DOM/scroll/theme, `postMessage`,
network/SSE, SQLite writes, untracked parsers, or preserving a stale
value during refresh when `{#await}` would flash). Reading
`$effect.tracking()` or `$effect.pending()` does not create an effect.

Rewrite instead when copying/resetting state (`$derived` or `{#key}`),
resolving a promise with no stale-value need (`{#await}`), or doing
work that belongs in an event handler. Name the external system in
review and flag any visible behaviour change before keeping it.

## Tests

Aim for less code to maintain, not fewer tests — every case should
name one bug it catches.

- Prefer observable results (OpenTUI frames, in-memory SQLite reopen,
  written files, offline test-provider requests) over recreating
  internals. Wait for frames, events or controlled promises instead of
  sleeping.
- Share setup only up to where behaviour differs, use `test.each` for
  input/output tables, and keep focused tests for complex logic,
  permissions, persistence, failure and cancellation.
- If a replacement is uncertain, check the lines with `test:mutation`
  and only add an assertion for an observable difference.

## Docs, skills and drift

- The code and the user decide; `docs/*.md`, the README and comments
  can be stale. Verify claims against the code before citing them and
  treat doc/code mismatches as bugs in the doc.
- Document what a thing is and does with its file path — no history,
  no rules that no code enforces, and no duplicated lists (link the
  source file instead).
- When auditing for drift, check `tools/checks/boundaries.ts`, look
  for comments admitting copies ("keep in step", "mirrors"),
  duplicated calculations across terminal/web, bare limits,
  pass-through re-exports and stale docs/demo/prompt text. Report
  `file:line` ranked by conflicting answers first, then drift-prone
  copies, then naming; fix what the user picks.
- Keep skills in `.agents/skills/<name>/SKILL.md` with `name` matching
  the folder and `# prettier-ignore` directly above a one-line
  `description` starting with "Use when" (parsed by
  `packages/model/src/context/agent/context.ts`).

## Verify before review

Make the diff self-contained (implementation, tests and docs). For
changes to tool access, limits or defaults, run
`pnpm run test:tool-parity` before and after. Run `pnpm run format`,
inspect the diff and run the relevant
[checks](../../../AGENTS.md#checks). State clearly if any verification
is outstanding; if asked to publish mid-task, stop editing and follow
[git-and-github](../git-and-github/SKILL.md).
