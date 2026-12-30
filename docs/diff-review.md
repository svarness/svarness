---
title: Diff Review
description:
  Compare recorded edits and patches beside chat. Switch files with
  Tab and keep your place while you type.
---

# Diff Review

Diff Review is built in. Choose _Review diff_ on an assistant reply
with recorded edits or a fenced unified patch to see its changes
beside the conversation. Below 110 columns the dock sits under the
transcript.

Diff Review opens pinned. File preview opens over chat. In either
panel, press Ctrl+P or click the pin or unpin label to switch modes.
Pinning returns focus to chat and replaces any other docked view.
Change both panels’ width under
[F2 → Appearance → Panel width](settings.md#appearance).

To find an earlier change, ask “Open the latest diff for
`src/app.ts`.” The `open_diff_review` tool looks for the most recent
assistant reply with that recorded path.

## Read a reply’s changes

- The heading shows the path and position. Press Tab for the next
  change or Shift+Tab for the previous one. A file edited twice can
  appear twice.
- Scroll the diff to compare the old and new line numbers. Press Alt+S
  to type in chat and again to return to the review. With the review
  focused, Esc closes it.
- _Reply snapshot_ shows a recorded [file edit](file-edits.md) and its
  status. If history omitted the contents, the view says so.
- _Reply text_ shows a unified patch quoted in a `diff` or `patch`
  code block. It does not mean the patch was applied.

Neither source reads the working tree. Use [Git](git.md) to review
what is on disk now or stage files for a commit.
