---
title: '@ mentions'
description: Find files, live sessions and agents in the composer.
---

# @ mentions

Type `@` at the start of a message or after a space. Type part of a
name to narrow the results. For example, `@cmdpick` finds
`command-picker.svelte`. Backtick code spans and fenced examples do
not open the picker or add file references.

The results unfold when `@` opens the picker, like the `/` menu.
Typing or moving the selection finishes the animation immediately.
[Reduce motion](settings.md) skips it.

| Key            | Action                                               |
| -------------- | ---------------------------------------------------- |
| Up / Down      | Highlight a result.                                  |
| Tab            | Open a folder, insert a file or select a recipient.  |
| Enter or click | Insert a path or select a recipient without sending. |
| Ctrl+G         | Show or hide the first lines of the selected file.   |
| Esc            | Close the picker without changing the draft.         |

## Message a session or agent

With Collaboration and Agents enabled in
[F2 → Extensions](settings.md#extensions), the main composer also
lists live sessions and agents. Type `@mess` and choose a Session or
Agent row. The `To` line identifies the recipient. For sessions it
shows a short ID and workspace; delivery uses the full ID, not the
name.

Selection completes the name where you typed it. Press Enter to send
all the text around the selected name directly to that recipient. If
delivery fails, the draft stays in the composer. Editing away the
address clears the selection. Typing a name without selecting a
recipient does not route a message.

With a [room](agents.md#rooms) open, selecting `@all` or
`@coordinator` at the start inserts a `/room` command. After prose,
the name stays in place and Enter runs the command. Type `/room @` to
search only that room’s aliases. In the room itself, completing a
member name keeps it at the caret. The composer title shows who will
be notified. Turning Collaboration off leaves the file picker
available.

## Files and folders

The file results show recent references and edits, then top-level
folders and files. Type `@apps/terminal/src/ui/` to search inside a
folder.

Selecting a path inserts text, not file contents. Paths with spaces
use `@"my docs/notes.md"`. The composer lists references above the
draft. Ctrl+G reads the file for display only. The model can read a
referenced file with its tools after you send the message.

In Git workspaces the picker searches tracked files and non-ignored
untracked files. Outside Git it checks `.gitignore` files and skips
`.git` and `node_modules` directories. A truncated list can be
narrowed by typing a directory. A path that isn't listed can still be
typed: press Esc to keep the text.

Sources: [file discovery](../packages/local/src/mention-files.ts),
[ranking](../packages/presentation/src/mention-search.ts),
[paths](../packages/presentation/src/mentions.ts),
[picker](../apps/terminal/src/ui/mentions/picker.svelte).
