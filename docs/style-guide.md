---
title: UI style guide
description:
  Match the terminal’s colours, frames, shortcuts and spacing in an
  extension, and find the code that draws them.
---

# UI style guide

One pattern covers most of the interface: **a heading with a marker,
and a line down the side of what it opens.** The marker says what a
row does. Colour says what happened and where you are.

## Style an extension view

Supply plain titles, labels, values and shortcuts. The terminal draws
the frame and controls for
[interactive views](extension-ui.md#interactive-views). Use
[theme colours](#colour) for meaning, [separators](#text) between
items and [the available width](#width) to lay out actions.

The component links below are for work inside the terminal itself.

## Rows

```
› Ran $ git status --short  exit 0  0.1s
⌄ Edited src/greet.ts +1 −1
│ -  return 'Hello';
│ +  return `Hello, ${name}`;

⌄ ts • 24 lines
│ import { clip_text } from './code-lines.ts';
```

- `›` starts a row that opens and `⌄` one that is open. A row that
  does not open has no marker, and no row has two.
- Commands, edits, checks, thinking, summaries, code and tables all
  use this row
  ([`ActivityRow`](../apps/terminal/src/ui/activity-row.svelte)). For
  built-in reply items,
  [`reply_items`](../packages/core/src/transcript.ts) pairs each fold
  rule with what the model receives. Other rows and the shared fold
  controls live in [`folds.ts`](../apps/terminal/src/ui/folds.ts).
- The marker has the colour of the result. The heading is plain text,
  except for a failure, which is `danger` throughout.
- The line has the colour of the marker. Beside code and tables it is
  `border`, because nothing succeeded or failed.
- Rows of activity follow each other without a blank line. Put one
  before and after prose, code and messages.
- Failed commands and failed file edits start open. Code and tables
  start open and fold only when longer than 20 lines or rows.
- Click the heading or anything under it to fold the row. Dragging
  selects text, and clicking a link only opens the link. The marker is
  the only hint.
- Ctrl+T opens or closes all activity and history. It leaves code and
  tables alone, so it never hides part of an answer. Ctrl+O folds the
  newest command.

## Lists

- The selected row has `accent` text on a highlighted background, and
  no marker for being selected. Show both: text colour alone is hard
  to see in some themes.
- `›` and `⌄` mean the same in a list as in the transcript.

## Colour

Colours come from the [theme](settings.md), by role:

| Role         | Used for                                                        |
| ------------ | --------------------------------------------------------------- |
| `text`       | Replies, headings and values                                    |
| `muted`      | Supporting text: labels, times, hints and thinking              |
| `accent`     | Titles, the selected row, links and other things you can act on |
| `border`     | Edges that need no attention                                    |
| `success`    | Something that worked                                           |
| `warning`    | Something running or waiting, or a warning                      |
| `danger`     | A failure                                                       |
| `user`       | Your own messages                                               |
| `surface`    | The background of your messages, callouts and panels            |
| `background` | Everything else                                                 |

- [`command_tone` and `change_tone`](../packages/presentation/src/commands/format.ts)
  choose the colour for a result. Something you declined or stopped is
  `muted`, not a failure.
- Keep `surface` rare in the transcript, so your messages stand out
  when you scroll.

## Frames

- _Message or callout_: a coloured left line on `surface`, from
  [`bordered_frame`](../apps/terminal/src/primitives/index.ts).
- _Panel, picker or editor_ `╭─ Model ─╮`: rounded corners with the
  title in the border. Pass
  [`Box`](../apps/terminal/src/primitives/box.svelte) a plain title;
  it adds the spaces. Use
  [`PickerFrame`](../apps/terminal/src/ui/picker-frame.svelte) for a
  picker.
- _Floating box_: the turn preview has an `accent` frame on
  `background`. It covers only its own width and never moves the text.
- The [composer border](../apps/terminal/src/composer/border.svelte)
  shows a centred Ctrl+End hint while scrolled up. It is not a button.
- _Divider_ `─` or `│`: one edge between neighbouring sections.
- _Table_ `┌─┬─┐`: supply Markdown rather than drawing the lines.

## Text

| Between               | Use          | Example                      | From                                                                                                     |
| --------------------- | ------------ | ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| Shortcuts             | Three spaces | `Enter save   Esc close`     | [`Hints`](../apps/terminal/src/ui/key-hints.svelte), [`hint_text`](../packages/presentation/src/keys.ts) |
| Counts                | Two spaces   | `12 turns  34 requests`      | [`stats_text`](../packages/presentation/src/format.ts)                                                   |
| Groups of counts      | `│`          | `34 requests  │  ↑42k  ↓8k`  | `stats_text`                                                                                             |
| Items, or a detail    | `•`          | `ts • 24 lines`              |                                                                                                          |
| Screens on a path     | `›`          | `Model › Personal role`      |                                                                                                          |
| A label and its value | `:`          | `Build failed: missing file` |                                                                                                          |

- A shortcut is a bold key and a muted action. Put the most useful one
  first.
- In a row of shortcuts, write Ctrl and a letter as `^G`. Write other
  keys in full, such as `Ctrl+Enter` and `Shift+Tab`. In a sentence,
  write `Ctrl+G`.
- `↑` marks input tokens and `↓` output tokens.
- Give the next action its own sentence after an error.
- Shorten with `…` using
  [`clip_text`](../packages/presentation/src/code-lines.ts), which
  measures terminal cells rather than characters.

## Movement

- Folding and scrolling ease over whole rows
  ([reveal-rows](../apps/terminal/src/ui/reveal-rows.svelte.ts),
  [smooth-scroll](../apps/terminal/src/primitives/smooth-scroll.ts)).
  F2 → Reduce motion makes them immediate.
- Nothing moves or changes while you are reading it. A thinking
  heading stays for at least 3 seconds
  ([`held_heading`](../packages/app/src/status.ts)), and a floating
  box covers text instead of pushing it.

## Width

Check narrow and wide terminals. Move a group onto its own line rather
than splitting a shortcut or hiding an action. An extension view can
read `view.width`.
