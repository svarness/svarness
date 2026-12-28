# Working on svarness

`apps/terminal` is the Svelte and OpenTUI coding harness. `apps/web`
is its read-only observability dashboard, not a second client.
`apps/reels` plays recorded terminal frames on `apps/site`.

Prefer removing the cause of complexity over adding mechanisms to
manage it. For fixes, see
[whole-project](.agents/skills/whole-project/SKILL.md).

Task-specific workflows live in [`.agents/skills/`](.agents/skills/).
Read the `SKILL.md` files whose descriptions match the task.

## Harness policy

Do not add, restore or tighten a built-in restriction without explicit
user agreement. This includes defaults, tool schemas and work
delegated to subagents. Before proposing a restriction, show the
user-visible failure and compare Pi. Optional policy belongs in
user-controlled extensions.

## Ownership

- `packages/domain` owns shared contracts and limits. `packages/rules`
  owns pure decisions and depends only on domain. Neither uses runtime
  built-ins or external packages in production. See
  [`tools/checks/policy.ts`](tools/checks/policy.ts).
- Share facts and decisions between terminal and dashboard, not
  necessarily wording or controls. Keep raw OpenTUI in terminal
  primitives. Dashboard buttons name shortcuts with
  `aria-keyshortcuts`.
- The [style guide](docs/style-guide.md) covers terminal colour,
  frames, separators and folding, and names the code for each.
- Keep extension features, docs and tests in `extensions/<folder>`.
  Extensions consume the published `svarness` API. The host builds
  without them. Keep host API changes separate from feature work.
  `apps/terminal/src/extensions` is host code; `.svarness/extensions`
  is project tooling.

## Checks

- During development, run relevant tests and
  `pnpm run check:boundaries`. Pass a source path to inspect its
  importers. For advisory notes, see
  [one-source](.agents/skills/one-source/SKILL.md).
- Add tests only for behaviour not already covered.
- After changing a default, run `pnpm run check:defaults:update` and
  commit `tools/checks/defaults-snapshot.json` with the change.
- Before merging, confirm `pnpm run check`, `pnpm run test` and
  `pnpm run build` pass once on the final revision. Passing CI counts.
