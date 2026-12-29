---
name: drift-audit
# prettier-ignore
description: Use when reviewing a large feature for drift or when asked to find duplicated or conflicting rules, limits, text or logic in svarness.
---

# Finding drift

Look for facts or decisions maintained independently in several
places. Identical labels alone do not establish a shared rule. Report
first; fix what the user picks.

Check `tools/checks/boundaries.ts` and `tools/checks/review.ts` for
scope. Look for equivalent logic under different names and conflicting
answers from separate sources.

## What to look for

- **Comments admitting a copy:** "keep in step", "same as", "mirrors",
  "duplicated because".
- _Contracts, limits and decisions:_ compare callers with
  `packages/domain` and `packages/rules`. Trace a filter or report
  figure from its source to `apps/terminal` and `apps/web`. Check
  whether they recompute the same result, not whether the controls or
  words match.
- _Agent instructions:_ compare `AGENTS.md`, matching skills,
  `packages/model/src/prompt/index.ts` and tool descriptions in
  `packages/model/src/tools/` with the active settings and code.
- **Docs versus code:** `docs/*.md`, the README and the demo tour
  (`packages/app/src/demo/`) describing commands, keys, settings,
  defaults or lists that the code has changed. A list copied into a
  doc (denylist, allowlist, env patterns) instead of pointing to its
  file.
- _One rule under several names:_ compare what callers need. The
  review detects matching function bodies, not equivalent behaviour.
- **Bare limits:** numbers in components, tools or routes that should
  name a shared constant.
- **Two ways to do one thing:** two helpers, components or code paths
  for the same action (for example, two frame-wait helpers, two width
  calculations).
- **Pass-throughs:** a package re-exporting what its callers can
  import directly.
- _Checks being worked around:_ compare the actual behaviour with the
  reason for any lint override in `vite.config.ts`.

Search the whole tree yourself; a list from a previous audit is not
the current state.

## Report

Give `file:line` for each place. Rank conflicting answers to the same
question first, then copies that can drift, then naming. Say whether
merging removes lines or adds them, and which package owns the rule.
