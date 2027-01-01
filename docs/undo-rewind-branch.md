---
title: Undo, rewind and branch
description:
  Revert file changes, go back to an earlier turn, or fork a session.
---

# Undo, rewind and branch

Each reply records the path and the before and after text of each
[file edit](file-edits.md). `/undo` does not revert shell commands.

- `/undo` (Ctrl+Z with an empty composer) reverts the file changes of
  the latest turn that has any. Run again to go back another turn. The
  conversation text stays; changes show as `Reverted` and the next
  request tells the model.
- `/rewind` (Esc Esc with an empty composer) lists turns, newest
  first. Up / Down to choose, then Enter rewinds conversation and
  files of that turn and later, `c` rewinds the conversation only, `b`
  branches. Rewinding puts the turn's message back in the composer.
  Usage of the dropped turns is forgotten.

## Fork a session or branch from an earlier turn

`/fork` copies the conversation through the latest reply and switches
to the copy. `/fork alternative-design` names the copy. During a
reply, the command waits for it to finish. To branch _before_ an
earlier turn instead, choose that turn in `/rewind` and press `b`.

Both create a saved session and leave the original conversation
intact. They share the same files: switching sessions does not undo
edits. Use `/history` to switch between them. Under the original, a
full copy shows as `↳ title (fork)` and an earlier branch as
`↳ title (from turn N)`.

## Which edits can undo and rewind restore?

[After compaction](compaction.md#undo-rewind-or-branch-after-compaction),
`/undo` still works. Rewinding or branching at or before the turn that
carries a compaction drops the summary.

Reverting is compare-and-swap, newest change first: a file is restored
only if it still holds what the change wrote. A file you edited since
is skipped and reported, for example
`Reverted 2 changes; 1 skipped: greet.ts changed since`. Undo and
rewind wait for an idle session.

[History](../packages/store/src/history/transcript.ts) saves both
versions of an edited file for undo after a reload. Large edits
increase session storage. [Retention](sessions.md) can remove older
undo data.

The observability log records an undo, and each turn a rewind drops,
as a `revert` event
([observability](observability.md#what-is-recorded)); a branch writes
nothing.

Source:
[session commands](../packages/app/src/commands/session-commands.ts),
[session switching](../packages/app/src/session/services.svelte.ts),
[history picker](../packages/app/src/history/options.ts),
[revert_text](../packages/app/src/revert-text.ts),
[apps/terminal/src/rewind-panel.svelte](../apps/terminal/src/rewind-panel.svelte),
[packages/core/src/conversation.svelte.ts](../packages/core/src/conversation.svelte.ts).
