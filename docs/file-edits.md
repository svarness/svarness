---
title: File edits
description:
  How the model changes files, and when a write is not made.
---

# File edits

`edit_file` accepts `old_text` and `new_text` for one replacement or
an `edits` array of those pairs. Each `old_text` must match a unique,
non-overlapping part of the same original file. If any edit fails,
nothing is written. A batch produces one diff and one change to undo.

Matching treats line endings alike. If exact matching fails,
[the matcher](../packages/domain/src/rules/file-edits.ts) normalizes
Unicode, quotes and dashes and trims trailing whitespace for
comparison. Text outside the matches is preserved. Duplicate matches
after normalization are rejected even for exact edits.

`write_file` creates or rewrites a file, including missing parent
folders. Each write applies at once.
[Compact activity](settings.md#appearance) lists the files changed.
Click a file's
[activity row](../apps/terminal/src/ui/activity-row.svelte) to see its
diff. Click the heading or the diff to close it. The file tools read
and write any path the operating system lets the svarness process use.

[Diff Review](diff-review.md) keeps a reply’s edits beside chat. To
inspect the current working tree or stage changes, open [Git](git.md).

- The [local writer](../packages/local/src/workspace/tools.ts) shows
  workspace files with relative paths. For example,
  `/work/app/..notes` appears as `..notes` when the workspace is
  `/work/app`. This affects the displayed path, not write access.
- Writes accept [UTF-8 text](../packages/local/src/file/checks.ts),
  including control characters. Undo uses full file snapshots, not the
  pages returned by `read`.
- Writes are compare-and-swap: if the file changed on disk since the
  model's snapshot, nothing is written and the model is told to
  re-read.
- Esc while a reply runs stops it.
- Inline diff length is the Inline diff setting (6, 12, 24 lines,
  full).
- A turn's changes can be reverted (see
  [undo-rewind-branch](undo-rewind-branch.md)).

To stop or ask before a call, add an extension that handles
`tool_call` (see
[tool hooks](extension-api.md#handle-tools-and-results)).

Source: [change.ts](../packages/model/src/tools/change.ts),
[change/run.ts](../packages/core/src/change/run.ts),
[conversation.svelte.ts](../packages/core/src/conversation.svelte.ts).

## Reading and listing

`read` returns up to 2,000 lines or 50 KiB of UTF-8 text, with the
next `offset` when more remains. `offset` starts at line 1; `limit`
requests fewer lines. A line longer than a page needs `run_command`.
Recognized [images](images.md) are returned as image attachments.

`list` sorts names before returning up to 500 entries or 50 KiB.
`limit` changes the entry count. The default path is `.`.

Source: [file/read.ts](../packages/local/src/file/read.ts),
[workspace.ts](../packages/model/src/tools/workspace.ts),
[limits.ts](../packages/domain/src/limits.ts).
