---
title: Observability log
description:
  Find a failed tool call, inspect a model request, compare costs and
  control how long the local log keeps private data.
---

# Observability log

To diagnose a failed reply, run `/observability tui`, press `f` to
show failures, then `n` to select one. Press Enter to inspect the
error, arguments and output. For a failure in another session, open
`/observability` and choose _Tools_ → the failed call.

## Views

- `/observability` opens the read-only browser dashboard. During a
  reply it opens the [current trace](#session-trace-in-the-browser);
  when idle it opens _Overview_.
- `/observability tui` or `/observability trace` opens the
  [terminal trace](#live-trace-in-the-terminal).
- `/observability 24h`, `/observability 7d`, `/observability 30d` or
  `/observability all` prints a [summary](#summary-report) without
  starting the dashboard.

If the browser doesn't open, use the private link printed in the
terminal. The [dashboard](../apps/web/src/dashboard/server.ts) runs on
`127.0.0.1`. Anyone with the link on that machine can inspect sessions
across workspaces. After exit or reload, run `/observability` again
for a new link.

Press Ctrl+K (Cmd+K on macOS) to find a report or session. Use
_Overview_ for cost and latency, _Sessions_ to find a trace by name,
ID, workspace or model, and _Tools_ for recent failures.

### Code Mode on the Tools page

The
[Code Mode report](../apps/web/src/client/observability/tools.svelte)
counts completed scripts separately from their nested calls. A script
can succeed even when a nested call fails. This doesn't show whether
the script retried the call or the task succeeded.

[Metrics](../packages/store/src/observability/queries.ts) cover only
scripts with recorded measurements. A cancelled script without an end
event can appear in session usage but not in the completed count.
Queue and startup times are totals. Bytes measure tool results sent to
the script and what the script returned, not billed tokens.

### Live trace in the terminal

Run `/observability tui` to inspect the
[live trace](../apps/terminal/src/trace/panel.svelte).

- ↑/↓ select a call. Enter opens it. Esc goes back.
- `/` searches, `f` shows failures and `n` jumps to the next one.
- `s` sorts, `t` filters by type, `p` pauses updates and `?` shows all
  keys.
- Ctrl+P pins the trace and returns to chat. Ctrl+X unpins it.

### Summary report

Run `/observability 24h` for turns, requests, tokens, cost, latency
and recent tool errors. Use `7d`, `30d` or `all` for a longer range.
Reports cover retained events across workspaces.

## Session trace in the browser

Open _Current session_ or choose a saved session under _Sessions_.

- _Trace_: select a bar to inspect a call. Press `f` for failures and
  `n` for the next one.
- _Turns_ and _Tools_: search and sort runs or individual calls.
- _Events_: inspect the masked JSON. Search for
  `type:tool_end tool:read` or `json:arguments.path=README.md` to find
  calls by tool or argument.
- _Context_: compare token counts and cache use by request. Check the
  model, reasoning setting and prompt previews when available. Open
  _Current session_ for the last request's
  [context breakdown](usage.md#what-fills-the-context).

Filtering the [timeline](../apps/web/src/client/trace/page.svelte)
doesn't change session totals or the chart. Totals add up call times;
the [chart](../packages/presentation/src/trace/activity.ts) counts
parallel work once. _Unattributed_ is elapsed time outside recorded
calls.

## What is recorded

The [local log](../packages/store/src/observability/columns.ts)
records model requests, timings, usage, errors and tool calls. Direct
calls include arguments and output. A `codemode` script counts once;
its nested calls show timing and outcomes separately.

Request events exclude reply text and thinking. The dashboard can show
replies from session history. Undo and rewind leave the original runs
in the log.

### Cost and usage

[Request cost](../packages/model/src/request/events.ts) comes from
model usage data. Missing cost counts as zero, so the report isn't a
bill. Check your provider's billing records for actual charges.

A trace covers one session. Each agent has its own session.
[Session usage](usage.md) includes all saved descendants and side
requests such as suggestions, session names and summaries. Side
requests don't appear in traces, and rewound turns drop out of
`/usage` but stay in the log until [retention](#retention) removes
them.

## Redaction and size

The terminal [masks known secrets](../packages/app/src/observe.ts) and
[recognisable credential patterns](../packages/local/src/redact/index.ts)
in tool arguments, output and errors. Private text can remain. Check
what's visible before sharing a trace, screenshot or database.

The
[stored event payload](../packages/store/src/observability/payload.ts)
is limited to 32,000 characters. Long arguments and output can be
truncated.

## Writes

For missing events, resume updates with `p`, clear filters and check
the date range. Run `/storage` to confirm the storage folder (events
live in `observability.db`, separate from `history.db` and
`settings.json`). Reports can lag behind live traces. A
[failed write](../packages/store/src/observability/index.ts) loses
that batch of events without stopping the reply.

## Retention

In F2 → [Data and retention](settings.md#data-and-retention), set
_Keep events for_ (default 14 days) and _Most events kept_ (default
100,000). At [terminal startup](../packages/app/src/storage.ts),
svarness deletes older events, then keeps only the newest up to the
count limit. _No limit_ skips the age cutoff, not the count limit.

Session history expires separately. The same
[limits](../packages/store/src/observability/retention.ts) apply
separately to message delivery metadata. Pruning that metadata doesn't
delete team or room messages.

## Message delivery

[Delivery records](../packages/store/src/observability/deliveries.ts)
show whether a message was accepted (`queued`), read (`inbox`),
consumed automatically (`steer`) or rejected (`failed`). `quiet` means
no notification. `unconfirmed` means the outcome is unknown.

- For peers, match the message ID across the sender's receipt and the
  recipient's session. Acceptance doesn't mean an answer arrived.
  [Room posts](agents.md#return-to-a-room) awaiting delivery don't
  count as exchanges. Delivery records omit message bodies. Tool
  arguments, output and session history can still contain the text.

## Eval runs

Open _Evals_ to inspect saved runs in this project. The dashboard
reads JSON reports in `.svarness/eval-results/` and `eval-results/`,
filtered by run start time. Choose _all_ for older results or _Refresh
evals_ after saving a report. Neither action runs a model.

Choose a run to see
[pass rates and cost per pass](evals.md#read-the-results). Expand a
case to see its checks, time and token counts. _Mixed results_ means
the same model or strategy both passed and failed that case. _Failures
only_ starts on when any attempt failed.

_Compare with_ selects a baseline. The dashboard flags different
cases, checks and attempt counts. It shows gains and losses for shared
models only when both reports have matching
[suite fingerprints](evals.md#compare-a-harness-change). _Run history_
shows pass rates and costs across the selected dates.

_View trace_ opens the recorded session for an attempt. A report
remains readable if its trace expired or the run used a different
`--db`. For reports saved elsewhere with `--out`, search _Sessions_
for the attempt's `session_id`. Strategy steps appear as separate
prompts in that trace.
