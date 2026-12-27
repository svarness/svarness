---
title: Keys
description: Terminal keyboard shortcuts.
---

# Keys

Handler: `onKeyPress` in
[apps/terminal/src/app.svelte](../apps/terminal/src/app.svelte).

| Key                          | Action                                                                                       |
| ---------------------------- | -------------------------------------------------------------------------------------------- |
| Enter / Shift+Enter          | Send / insert a newline (terminal support varies)                                            |
| Enter while replying         | Queue the message for after the reply (see queue)                                            |
| Ctrl+Enter while replying    | Redirect the current task with waiting messages and any text in the composer                 |
| `@` / `/`                    | Search workspace files / browse slash commands                                               |
| `!` / `!!` then Enter        | [Run a command](shell.md#from-the-composer) and share the result / keep it local             |
| Tab / Enter in `@`           | Browse a folder / insert its path. Both keys insert a file path.                             |
| Ctrl+G in `@`                | Show or hide a preview of the selected file                                                  |
| Tab in a picker              | Complete the highlighted entry without sending                                               |
| Tab on an empty composer     | Take the suggested next prompt into the composer; never sends                                |
| Ctrl+G in chat               | [Composer menu](#writing-a-message): preview, search, quote, save                            |
| Home / End in the composer   | Move to the start / end of the current line                                                  |
| Up / Down in the composer    | Recall your prompts (this session, then the workspace)                                       |
| Up (empty composer, queue)   | Take your newest queued item back to edit                                                    |
| Backspace after `[Image #n]` | Remove that image attachment                                                                 |
| Hold Space (Talk on)         | Dictate at the caret; release to stop, Esc cancels (see talk)                                |
| Esc while busy               | Stop the newest running composer command, otherwise stop the turn                            |
| In `/observability tui`      | ↑/↓ select, Enter expand/inspect, `/` search, `s` sort, `t` type, `?` all keys               |
| Ctrl+P in the trace          | Pin or unpin the live trace and return to the composer                                       |
| Ctrl+Z (empty composer)      | `/undo`                                                                                      |
| Esc Esc (empty composer)     | `/rewind` (within 800 ms)                                                                    |
| Click / Ctrl+click a link    | Preview a file or open a URL in the default application                                      |
| Click a successful Read row  | Preview the file; PgUp/PgDn scroll, Esc closes                                               |
| Click a `›` or `⌄` heading   | Open or fold that item. Clicking what it opened also folds it                                |
| Drag to select text          | Copy the selection to the clipboard                                                          |
| Right-click                  | Paste clipboard text into the focused input without sending                                  |
| Left-click outside a panel   | Esc: settings, pickers and the other panels float over the conversation                      |
| `/agents`                    | Open the agent picker                                                                        |
| Up / Down in the panel       | Move the selection without opening a conversation                                            |
| Enter in the panel           | Open the selected agent or return to its parent on the Back row                              |
| h on an ended row            | Hide it from the panel; keep its saved session in history                                    |
| x in the panel               | Stop the selected agent                                                                      |
| Esc in the panel             | Return from an agent to its picker row, or close the picker                                  |
| Ctrl+T                       | Toggle activity, thinking, reply usage, compaction summaries, team messages and long prompts |
| Ctrl+O                       | Open or close the newest shell or codemode output                                            |
| Tab / Shift+Tab in a diff    | Next or previous change in the [reply snapshot](diff-review.md)                              |
| Alt+S with a side view open  | Switch focus between chat and the extension side view                                        |
| Ctrl+P                       | Pin the newest live widget still in its reply                                                |
| Ctrl+X                       | Unpin the trace if pinned, otherwise the newest pinned widget                                |
| F2                           | Settings; PgUp / PgDn jump between sections, Enter folds one                                 |
| F6                           | Theme selector: ↓/↑ or j/k preview one row, Shift+↓/↑ jumps five                             |
| PgUp / PgDn                  | Glide one screen at a time through the transcript                                            |
| Alt+↑ / Alt+↓ in Navigator   | Jump to the previous or next prompt                                                          |
| Alt+J in Navigator           | Return to where you were before the first jump                                               |
| Ctrl+End                     | Jump to the end of the log and follow new output                                             |
| Ctrl+Home                    | Jump to the top of the log                                                                   |
| Ctrl+C                       | Clear the draft and say to press again; a second press within two seconds quits              |

Choose [F2 → Appearance → Scroll → Navigator](settings.md#appearance)
for a
[prompt navigator](../apps/terminal/src/primitives/navigator.svelte)
on the right of a scrollable transcript. Hover to preview a prompt,
its turn number, recorded duration and changed files. Click to jump.
Up to nine marks cover the conversation. When a mark represents
several prompts, use the wheel over it to choose one.

The heavy dash marks your position. Edits use the theme’s success
colour, failed commands use warning and errors use danger. The last
mark shows `●` while a reply runs and `↓` for new output below you.

[Transcript links](../apps/terminal/src/transcript/links.ts) open on
release, not on drag. URLs such as `https:` and `mailto:` open in the
[default application](../packages/app/src/system.ts) on the machine
running svarness.

[File links](../packages/app/src/transcript/link-href.ts) resolve from
the workspace and can point outside it. Absolute paths, `~/`, symlinks
and `file:` URLs open in the terminal. The
[read-only preview](../apps/terminal/src/transcript/file-preview.svelte)
slides in and out on the right and fills a narrow terminal. Scroll
with the wheel, arrows or PgUp/PgDn. Files use syntax colours by
extension. Markdown opens rendered; Tab switches between the rendered
view and highlighted source.

Click a reference such as `src/main.ts:89` in prose or inline code to
open the source with line 89 highlighted. Markdown links such as
`[line 89](src/main.ts#L89)` open the same view.

[Right-click](../apps/terminal/src/clipboard.svelte.ts) reads text
from the desktop running svarness through OpenTUI. In a remote
session, use the terminal’s paste shortcut to paste from the local
machine.

Ctrl+Enter needs the kitty keyboard protocol (kitty, WezTerm, Ghostty,
foot, recent iTerm2); Alt+Enter does the same, for terminals without
it.

The agents panel's keys are in [agents](agents.md).

## Writing a message

[Ctrl+G](../apps/terminal/src/composer/tools.svelte.ts) opens the main
composer menu. Type part of an action name to find it. In the file
picker Ctrl+G previews the file instead.

| Key                             | Action                                                                                  |
| ------------------------------- | --------------------------------------------------------------------------------------- |
| Alt+P                           | Toggle a live Markdown preview with the destination, references and estimated tokens    |
| Alt+M                           | Expand or shrink the editor without moving the caret                                    |
| Ctrl+R                          | Search your previous prompts. Enter edits a copy; Esc leaves the draft alone.           |
| Ctrl+S                          | Save a named text draft for this workspace                                              |
| Alt+Q                           | Quote selected transcript text, or choose a message to quote                            |
| Alt+E                           | Edit the draft in an [external editor](../packages/app/src/composer/external-editor.ts) |
| Shift+Home / Shift+End          | Select to the start / end of this line                                                  |
| Ctrl+Left / Ctrl+Right          | Move by word                                                                            |
| Ctrl+] / Ctrl+Alt+]             | Type a character to jump forward / backward on this line. Esc cancels.                  |
| Ctrl+Backspace / Ctrl+Delete    | Delete the preceding / following word                                                   |
| Ctrl+U / Ctrl+K / Ctrl+W        | Cut to line start / line end / previous word                                            |
| Ctrl+Y / Alt+Y                  | Paste the last cut / cycle through earlier cuts                                         |
| Ctrl+Z with text / Ctrl+Shift+Z | Undo an edit / redo it                                                                  |
| Ctrl+- / Ctrl+.                 | Undo / redo editing, including when the field is empty                                  |
| Ctrl+B / Alt+I / Alt+C          | Wrap the selection in strong, emphasis or inline code markup                            |
| Tab / Shift+Tab                 | Indent / outdent selected lines, list items and code                                    |

[Shift+Enter](../apps/terminal/src/primitives/composer-edit.ts)
continues a list or task, and leaves a list on an empty item. After an
opening code fence it inserts the closing fence and puts the caret
between them. Ctrl+J also adds a line in terminals that distinguish it
from Enter. Plain Enter still sends. Up and Down move through wrapped
rows before browsing history. Returning to the draft restores the
caret and selected recipient.

[Preview](../apps/terminal/src/composer/panes.svelte) sits beside the
editor when there is room, otherwise above it. Alt+P and Alt+M also
work in room composers. The main
[transcript](../packages/ui/src/user-text.svelte) renders your
Markdown without turning example directives into live components. Use
Ctrl+G → Copy message as Markdown for the original source.

- Stash draft puts the current draft aside for a quick question.
  Restore or swap it from Ctrl+G in the same conversation. A stash is
  in memory, including attachments and the recipient.
- Save draft stores the text and caret in the local
  [workspace library](../packages/history/src/draft-library.ts). Open
  saved draft restores both. Select recipients again and reattach
  images.
- A [large text paste](../packages/app/src/composer/pastes.ts) in chat
  (over ten lines or 1,000 characters) can appear as a marker. Preview
  and send use the full text. Choose Expand pasted text to edit it.
- The external editor uses `VISUAL`, then `EDITOR`, then `vi` or
  Windows Notepad. For a graphical editor, set its wait flag, for
  example `EDITOR="code --wait"`. Save and exit to return without
  sending.

## Markdown snippets

A [snippet](../packages/app/src/composer/library.ts) is reusable draft
text. Save a phrase once and insert it into a message, or reuse a
prompt without sending it.

In the main composer, type `;` at the start of a word to browse
snippets. Type `;br` to filter, then press Tab or Enter to replace the
shortcut with editable text. Esc leaves the shortcut alone.

For example, put the following in `branch.md` to use `;branch`:

```markdown
Make a branch, commit in logical groups, push and open a PR.
```

- Personal: `~/.config/svarness/snippets/` (under `XDG_CONFIG_HOME` if
  set).
- Project: `.svarness/snippets/`. A project file overrides a personal
  file with the same name.

Edit the Markdown directly. Rename the file to change its trigger. The
picker lists files when it opens and reads the text on insertion.
Ctrl+G → Save as snippet writes the draft text to a project file.
Insert snippet and Delete saved draft or snippet also work with
snippets previously saved in the local database.
