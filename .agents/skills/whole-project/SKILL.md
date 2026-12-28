---
name: whole-project
# prettier-ignore
description: Use when fixing a svarness bug or planning or reviewing a change across packages or user-facing surfaces.
---

# Trace a change across svarness

Start with the failure the user saw. Trace it to the decision that
caused it. Before adding a workaround, check whether that decision
belongs there at all. Try removing the mistaken assumption first.

Separate the immediate fix from any wider redesign. Explain which
responsibility would move, what code could go away and how another
caller would use the result. If the small fix is enough, stop there.
Verify the original failure and the behaviour other callers rely on.

## Check affected callers

Follow the affected behaviour from its owner to its callers.
`pnpm run check:boundaries <source-path>` lists static value imports.
For ownership decisions, see [one-source](../one-source/SKILL.md).

- The terminal uses `packages/ui` and `packages/presentation`. The
  dashboard uses HTML and its own controls. If both display the same
  data, check the result in each with
  [ui-check](../ui-check/SKILL.md).
- For a host command, key or setting, check the relevant `docs/` page
  and `apps/terminal/src/docs.test.ts`. Check whether the README,
  `packages/app/src/demo/` tour or `packages/model/src/prompt/` also
  describes the changed behaviour.
- For changes crossing the host API, see
  [extension-boundaries](../extension-boundaries/SKILL.md).
