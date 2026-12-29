---
name: commit-groups
# prettier-ignore
description: Use when committing svarness work or deciding which published packages need Changesets.
---

# Commits in logical groups

Commit only when asked. On `main`, leave the push to the user unless
asked to push. For delegated work, see
[subagent-prs](../subagent-prs/SKILL.md). Never rewrite pushed history
or touch a stash you did not make.

## Publish the reviewed diff

When the user asks to branch, commit, push or open a PR for local
work, treat that request as approval of the current diff and any
requested Changesets, not permission to keep developing. If another
edit is needed, even for formatting or a failing test, explain what
needs to change and why. Wait for approval before editing and leave
the additional changes uncommitted for review.

## Before each commit

- Format before review, not during publication. Amend only when the
  user asks.
- Check the staged and unstaged diffs and untracked files. Stage only
  the reviewed change. Check `git diff --cached --check` before
  committing.
- Include a
  [changeset](../../../docs/releases.md#prepare-release-intent) with
  each user-visible package change. Check what ships, including
  bundled guides, README links and npm metadata. Select the CLI and
  affected extensions independently. Use a short user-facing summary
  and the lowest fitting bump. Check `pnpm exec changeset status`.
- Website, CI or contributor-only work does not require a package
  bump. A [version PR](../release/SKILL.md#prepare-the-version-pr)
  consumes pending changesets; do not create a new bump for the
  version update itself.

## Grouping

- Group by change, not by folder: one feature, one rename, one fix
  each. Messages follow `git log` style: plain sentences, no prefixes.
- Keep unrelated work out of the commit, including other agents'
  edits.

Report commit hashes and subjects.
