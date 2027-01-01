---
title: Ask User (ask_user)
description:
  Answer a single choice or review several independent questions
  together in the terminal.
---

# ask_user

With the
[Ask User extension](official-extensions.md#ask-user-choose-from-a-list-in-chat)
installed, the model calls `ask_user` when it needs a choice only you
can make, such as which package to change. It is not an approval step.
You can dismiss the question and the model carries on.

## What the model sends

- `question` and `options`: 1 to 30 options, each a `label` and an
  optional `description`.
- `multi_select`: let you pick more than one. Default false.
- `free_text`: let you type an answer that is not listed. Default
  true.

For 2 to 8 independent choices, the model can send `questions`
instead. Each entry takes the fields above and an optional `title` for
its tab. A follow-up that depends on an earlier answer belongs in a
separate call.

The tool call waits for your answer. Stopping the turn cancels it. The
_Ask User_ switch in [F2 → Extensions](settings.md#extensions)
controls only `ask_user`. Run `/reload` after changing it. Print mode
and piped input never offer the tool. [Other prompts](#other-prompts)
still work.

## Answering

The question opens in a picker. If another panel (settings, history, a
picker) is open, the question waits until it closes.

Type to filter, ↑/↓ to move, Enter to choose, Esc to dismiss. With
`multi_select`, Space ticks a choice while the filter is empty and
Enter answers the ticked choices (or the highlighted one if none is
ticked). `Other…` opens a line to type your own words; Esc there goes
back to the list.

The picker trims typed answers. If the text exceeds the
[answer limit](../packages/app/src/questions.ts), the question stays
open with the length and limit shown. Shorten the text and press
Enter.

The reply shows the question and the answer as a quote. The model gets
the chosen labels and any typed text.

## Answering several questions

Tab and Shift+Tab switch questions. Click a tab to jump to it. Each
keeps its filter, ticks and typed answer. Enter confirms the current
answer and moves to the next unanswered question. A tick on the tab
marks a confirmed answer.

After the last answer, review the list. Click an answer or use Tab to
edit it. Enter on the review sends all answers in the original
question order. Esc in a list or on the review dismisses the whole
form. No partial answers are sent. See the
[panel](../apps/terminal/src/questions/panel.svelte).

## Other prompts

The project trust question (see trust) and the question whether to
merge an agent's branch (see [agents](agents.md#landing-a-branch)) use
the same panel. Only one question can be active at a time. A second
request from the model fails and the model is told why. The merge
question and [extension forms](extension-ui.md#forms) wait their turn
by default.

## How the question panel works

- Shared forms and pending questions:
  [questions](../packages/app/src/questions.ts).
- Terminal panel:
  [apps/terminal/src/questions](../apps/terminal/src/questions/index.ts).
- [Load an extension automatically](installing-extensions.md#load-an-extension-automatically).
