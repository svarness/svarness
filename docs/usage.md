---
title: Usage and telemetry
description:
  Set a session cost limit, inspect model and tool usage and see what
  fills the context window.
---

# Usage and telemetry

Use `/usage` to [check tokens and cost](#check-usage-during-a-session)
or `/context` to
[see what fills the context window](#what-fills-the-context).

## Set a session cost limit

Start with `svarness --max-cost 2.50` to set a budget of US$2.50.
`--max-cost USD` takes a positive amount. The
[session](../apps/terminal/src/open-app.ts) counts recorded costs,
including completed requests in the current turn. It
[checks the limit](../packages/core/src/conversation.svelte.ts) before
starting a turn and after each model request. The last request can
take you over budget. Once the limit is reached, the turn stops and
further prompts in that session stop without making another request.

## What usage data is recorded

Recorded as numbers only, in `observability.db` (the local
observability database):

- Per model request: provider, model, tokens (input, output, cache
  read, cache write), cost, start and end time, stop reason. A failed
  request stores a generic error.
- Per completed direct tool call: name, start and end time, error
  flag, result size in bytes.
- Per side request (made beside the conversation: the next-prompt
  suggestion, a session's automatic name, a compaction summary): kind,
  provider, model, tokens, cost, start and end time, stop reason. A
  side request belongs to a session, not a turn, so a rewind keeps it.
- Not recorded here: prompts, replies, tool arguments, tool output,
  provider error text. Usage queries read the same
  [observability events](observability.md) table while excluding
  payloads.

A [Codemode script](commands.md#codemode) counts as one direct call.
Its nested calls appear separately in
[observability](observability.md#what-is-recorded), not in
[reply telemetry](../packages/core/src/reply/telemetry.ts).

## How session and agent costs are counted

The [session report](../packages/app/src/session/trace.ts) includes
the current session and every
[saved descendant](../packages/store/src/history/agents.ts) once in
the totals, cost by model, top tools and side requests by kind.
[Usage queries](../packages/store/src/observability/usage.ts) rank
tools by total calls and average the duration of all calls to each
tool. Each agent line shows only that agent’s work, already included
in the total. [Labels](../packages/app/src/agent/labels.ts) show the
path to a worker and distinguish same-named siblings by session ID.
Name-based details such as [sandbox time](sandboxes.md#cost) appear
only for unique names. Workspace totals count each session once,
without separate agent lines.

Side requests add tokens and cost to `/usage` but do not increase the
turn count, main request count or duration. The usage line after a
reply and the context meter exclude side requests and agent activity.

During a reply, session usage shows the total request count, the
[running turn’s completed requests](../packages/app/src/session/services.svelte.ts)
with their tokens and cost, and saved totals separately. A request
still streaming is not counted. Charts and workspace usage show saved
figures.

## Check usage during a session

- `/usage` shows a [snapshot](../packages/app/src/usage-text.ts) in
  the terminal. It names the session and last model when available,
  charts tokens, recorded cost by model and the most-used tools, and
  shows context use and cache hits. The cache percentage is reads
  divided by input plus cache reads and writes. Click _Agents_ or
  _This workspace_ to expand their figures.
- `Worked for 4.5s` after each finished reply. Press Ctrl+T to see its
  model, requests, tokens and cost too. The time is the reply's span
  (first request or tool start to last end, the span /usage sums). The
  [timer](../packages/presentation/src/format.ts) shows `4.5s`,
  `24m 18s` or `1h 2m 3s`. `↑` marks input tokens and `↓` marks output
  tokens.
- While a turn runs, the composer title shows the elapsed time since
  you sent it. It spans retries, tool rounds and steering; the next
  queued message starts its own.
- `::usage(scope=session|workspace)` in a reply and
  `/watch usage scope=workspace` as a live widget show the same totals
  as `/usage`, including failed tool calls. The widget displays the
  [source’s last reading](../packages/app/src/widgets/usage-source.svelte.ts).

## Context meter

The footer's right edge shows how full the model's context was at the
last request, for example `42k / 200k (21%)`:

- Used is the last request's input, cache read and cache write tokens
  from the records above; the
  [context window](settings.md#context-and-compaction) is the one used
  for that request.
- It turns the warning colour from 80% of the window. The threshold is
  fixed, not a setting.
- [Reopening a session](sessions.md#what-gets-restored) restores the
  last request's meter and `/context` breakdown when saved. A later
  [compaction](compaction.md) replaces the meter reading with its
  estimate until the next request. No meter appears without a recorded
  request and a known window.
  [context-meter.ts](../packages/domain/src/rules/context-meter.ts).
- On a narrow terminal the key hints are cut short; the meter stays.

## What fills the context

`/context` lists the parts of the last request, largest first. Each
[bar](../packages/app/src/agent/commands.ts) shows the part’s share of
what was sent, not of the model’s whole window:

- the system prompt's sections, each project file (`AGENTS.md`,
  `CLAUDE.md`), the skill list and the tool definitions;
- your messages, replies, images, tool calls and thinking in tool
  rounds;
- tool results: the three largest by name, the rest together.

Each part is [estimated](../packages/model/src/token-estimates.ts)
from its character count and a fixed size per image, then scaled to
the real input count of the last request. The line above the list
shows the estimate before scaling. Live requests include completed
tool rounds from earlier turns until [compaction](compaction.md). The
breakdown names the tool, not its arguments or output
([breakdown.ts](../packages/model/src/context/breakdown.ts)).

The breakdown needs a live model; the offline demo shows the meter
only.

Records are keyed by workspace, session and turn. Records of turns
discarded by rewind are deleted.

Source:
[packages/store/src/observability/usage.ts](../packages/store/src/observability/usage.ts).
