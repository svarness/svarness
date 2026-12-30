---
title: Live widgets (watch and unwatch)
description: Live values in a reply or pinned beside the conversation.
---

# Live widgets

A widget is a tool result that stays reactive. The model starts one
with the `watch` tool; it shows in the reply as
`● live  file greet.ts • 3s`. The model reads the current value with
`read_widget` (instead of re-running a tool), moves it out of the
reply with `pin`, and stops it with `unwatch`.

You start one with `/watch <source> [key=value …]`, for example
`/watch file greet.ts`; it is pinned straight away. `/pin <id>` moves
a widget out of a reply, `/widgets` lists them, `/unwatch <id>` stops
and unpins one. With no id, `/unwatch` and Ctrl+X unpin the newest
pin. Click `×` on a pinned widget to unpin it.

Click `pin ^P` in a live widget's header to pin it from a reply.
Ctrl+P pins the newest live widget still in its reply. A widget in a
reply stays live until it is pinned, unwatched by you or the model, or
the conversation is rewound past it.

## Pinned widgets

Pinned widgets stay visible while the conversation scrolls. A terminal
at least 110 columns wide stacks them on the right with the pinned
live trace. Set the column width in
[F2 → Appearance → Widget width](settings.md#appearance). The column
shrinks if needed to leave 63 columns for chat plus padding and a gap.
Resizing leaves the saved choice unchanged. Below 110 columns, widgets
move to a strip above the composer (three rows, then
`+N more pinned`). A widget a reply started stays in that reply until
pinned. Pins are saved with the session; resuming starts them again
from their source and arguments. Source:
[packages/app/src/widgets/pins.ts](../packages/app/src/widgets/pins.ts),
[apps/terminal/src/widgets/pins.svelte](../apps/terminal/src/widgets/pins.svelte).

## Sources and limits

| Source       | Arguments | Shows                                         |
| ------------ | --------- | --------------------------------------------- |
| `file`       | `path`    | The file, re-read on change (100 ms debounce) |
| `git_status` | none      | Branch and changed files (300 ms)             |
| `usage`      | `scope`   | [Session or workspace usage](usage.md)        |

File paths can be relative to the workspace (including `../`),
absolute or start with `~/`. For example, `/watch file ../notes.txt`
follows changes in the parent folder.

`/watch` also takes a short source name when only one source starts
with it (`/watch git` is `git_status`) and `status` for `git_status`.
In the terminal, Tab after `/watch ` completes source names, then the
`key=` arguments the source takes. Source:
[packages/app/src/widgets/watch-completion.ts](../packages/app/src/widgets/watch-completion.ts).

Limits:

- No model-supplied commands. `git_status` runs one fixed
  `git status`.
- Text the model reads is at most 16 KiB. `file` keeps 200 lines (the
  terminal draws 40).
- Changes under `.git` (except `HEAD`, `index`) and `node_modules` do
  not refresh `git_status`.
- Widgets end on new session, rewind past them, or quit. A resumed
  session shows a reply's widgets as `● ended` with their last value.

Source:
[packages/local/src/widgets.ts](../packages/local/src/widgets.ts),
[packages/model/src/tools/widget.ts](../packages/model/src/tools/widget.ts),
[packages/app/src/commands/widget-commands.ts](../packages/app/src/commands/widget-commands.ts).
