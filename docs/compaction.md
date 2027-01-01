---
title: Compaction
description:
  Older turns replaced by a summary the model writes when the context
  fills up.
---

# Compaction

Compaction replaces the turns before the recent ones with a summary
the model writes. Only what is sent to the model changes: the
transcript, `/history`, search and `/rewind` still have every turn.

- _Automatic:_ once fewer tokens of the model's window are left than
  the Compact automatically setting (F2), the conversation compacts
  before the next request: after a turn, or between tool calls in a
  long one. The default is 16,384 tokens left. If the provider says a
  request does not fit, the conversation compacts and the request is
  sent again once. Off disables both.
- _`/compact [focus]`:_ compacts now. Text after the command tells the
  summary what to focus on.

## What compaction keeps and summarises

- Keep when compacting in F2 sets how much recent conversation stays
  as it is (about 20,000 tokens by default). The cut is at a user
  message, or before a tool call inside a longer turn. That turn keeps
  its request and its latest tool calls, and the summary covers the
  first ones. Each tool call stays with its results. If nothing older
  is left, nothing happens.
- If what is kept still leaves too little room, or the summary fails,
  a turn goes on without another summary until a request does not fit.
  When a turn includes an
  [extension attachment](extension-ui.md#send-an-attachment),
  compaction keeps the original message with its attachment. The
  attachment is not sent to the summariser.
- The current model gets a text transcript with tool calls and the
  first 2,000 characters of each result, without thinking blocks or
  image data. It writes a structured summary without a thinking
  request. A later compaction updates the earlier summary.
- Kept beside the summary whatever it says: the files the summarised
  turns edited, the skills they read, the widgets pinned at the time,
  and files reverted with `/undo` since.
- A card above the first kept message says how many turns it covers
  and the context before and after (an estimate). Click it or press
  Ctrl+T to read the summary. The context meter drops to the estimate
  until the next request.
- A successful compaction replaces the covered tool rounds with the
  summary. [Reopening the session](sessions.md#what-gets-restored)
  keeps the summary and the more recent rounds.

## Compaction cost

The summary is one request, recorded in `/usage` as the side request
kind `compaction`. Its input is the summarised turns: up to the
model's window less the kept turns and the reserve.

## Undo, rewind or branch after compaction

`/undo` works across a compaction; the next request lists the reverted
files beside the summary. Rewinding or branching at or before the turn
that carries a compaction drops it, and the notice says so. The
transcript of those turns is sent again; raw tool rounds already
summarised are not restored.

Source:
[packages/core/src/compaction.ts](../packages/core/src/compaction.ts),
[packages/model/src/compaction.ts](../packages/model/src/compaction.ts),
[packages/model/src/prompt/summary.ts](../packages/model/src/prompt/summary.ts).
