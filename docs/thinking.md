---
title: Thinking display and level
description:
  Show the model's reasoning, and choose how much it reasons.
---

# Thinking

In F2 → Model, choose a Thinking level: Off, Minimal, Low, Medium,
High, Extra high or Max. Only levels the chosen model accepts are
offered. The setting appears for reasoning models.

## Show or hide reasoning

- When the model sends reasoning, the composer shows `Thinking…` and
  the elapsed time. If the reasoning has a line of only bold text, the
  composer shows the latest one as a heading, for at least 3 seconds.
  When reasoning ends, the same spot shows a short status such as
  `Reading files… 1s` or `Working… 4s`.
- Press Ctrl+T to show reasoning between the tools and answers it
  preceded, including the block being written. Click a heading to fold
  or reopen one block. Press Ctrl+T again to hide the history. This
  also toggles [other folded content](keys.md).

## OpenAI and Codex reasoning summaries

Svarness asks OpenAI Responses and Codex models for an `auto`
reasoning summary. Set `SVARNESS_REASONING_SUMMARY` to `concise` or
`detailed` to ask for another one, and `SVARNESS_DEBUG_PAYLOAD=1` to
print the outgoing `reasoning` field to stderr (run with
`2>payload.log`).

Source: [packages/app/src/status.ts](../packages/app/src/status.ts),
[packages/model/src/protocol.ts](../packages/model/src/protocol.ts),
[packages/model/src/reasoning-summary.ts](../packages/model/src/reasoning-summary.ts),
[apps/terminal/src/ui/messages.svelte](../apps/terminal/src/ui/messages.svelte),
[apps/terminal/src/ui/thinking.svelte](../apps/terminal/src/ui/thinking.svelte).
