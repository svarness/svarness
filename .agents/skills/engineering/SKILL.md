---
name: engineering
# prettier-ignore
description: Use when implementing, fixing, simplifying or reviewing svarness behaviour or architecture.
---

# Solve the requested problem

Start with what the user wants to do. Trace the behaviour to the code
that decides it. Before adding a workaround, check whether removing a
mistaken assumption solves the problem.

## Keep decisions with their owner

Reuse the existing decision. Keep it with the feature unless callers
need the same rule. Equal values alone don't mean the rules are the
same. For shared contracts and limits use `packages/domain`; for
shared pure decisions use `packages/rules`. Share facts between the
terminal and dashboard, not necessarily wording or controls.

`pnpm run check:boundaries <source-path>` lists importers. Use it to
check affected callers, not to expand the task to unrelated findings.

## Preserve what users can do

When exposing an existing tool, preserve the actions users can combine
in one request. For a proposed exception, name the action, the failure
and the report, trace or reproduction that shows it. A hypothetical
test case isn't evidence. Follow the
[harness policy](../../../AGENTS.md#harness-policy).

Before inventing new harness behaviour, compare Pi in `../my-pi`. Use
slash commands with Tab completion for features and F2 for settings.
Prefer queueing input to blocking it while the model works.

## Verify the outcome

For changes to tool access, limits or defaults, run
`pnpm run test:tool-parity` before and after. Test uncovered behaviour
at its owner. Verify the requested outcome and stop when the relevant
[checks](../../../AGENTS.md#checks) pass.
