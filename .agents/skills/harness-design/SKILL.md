---
name: harness-design
# prettier-ignore
description: Use when proposing, changing or reviewing a svarness feature, tool, restriction, command, key, setting or security policy.
---

# Designing harness features

## Start from the basics

- A harness is: context, model, tool call, result back into context.
  Add only what serves that loop.
- Do not add approval gates for actions the user requested. File edits
  and shell commands run without built-in approval prompts. For
  optional review of model calls, use the `tool_call` extension hook
  (`packages/model/src/tools/dispatch.ts`). Commands the user types
  with `!` or `!!` do not go through this hook.
- Compare with Pi (`../my-pi`, `@earendil-works/pi-*`) before
  inventing a behaviour, and reuse pi's packages where they fit.

## Decisions are the user's

- For built-in restrictions, follow the
  [harness policy](../../../AGENTS.md#harness-policy) and use
  [edge-cases](../edge-cases/SKILL.md) to establish the failure.
  Explain why the ordinary path or an
  [opt-in extension](../../../docs/extension-examples.md) cannot
  address it. A previous implementation or a Pi limit is not consent.
- Offer the sign-in methods declared by `@svarness/ai` without a
  separate provider allowlist (`packages/model/src/access/index.ts`).
- Run `pnpm run test:tool-parity` before and after changing tool
  access, limits or defaults. These offline tests also run in the
  normal CI suite. For an uncovered behaviour, add a regression at its
  owner.
- Ask before choosing a default that changes friction or safety; offer
  a recommendation.

## Naming and interaction

- Use terms coding-agent users already know (`@` for files, not
  `/target`). Features go behind slash commands with Tab completion,
  not F-keys; settings stay on F2.
- Document commands, keys and settings in `docs/`. See
  `apps/terminal/src/docs.test.ts` for automated coverage.
- Input should not be blocked while the model works; prefer queueing
  and safe mid-turn commands.
- Measure before choosing between options (benchmarks with medians,
  offline work only).
