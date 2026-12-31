---
name: git-and-github
# prettier-ignore
description: Use when committing svarness work, adding Changesets, delegating or opening pull requests, checking CI, triaging issues or tracking epics.
---

# Git, pull requests and GitHub workflow

Commit only when asked. On `main`, leave pushing to the user unless
asked. Never rewrite pushed history or touch a stash you did not make.

## Publish the reviewed diff

When asked to branch, commit, push or open a PR for local work, treat
that as approval of the reviewed diff and any requested Changesets —
not permission to keep developing. If another edit is needed (even
formatting or a failing test), explain why and wait for approval.

## Commits and Changesets

- Format before review, not during publication. Amend only when asked.
- Stage only the reviewed change and check `git diff --cached --check`
  before committing.
- Group by change, not by folder (one feature, rename or fix each).
  Use plain imperative sentences matching `git log` — no prefixes.
- Add a [changeset](../../../docs/releases.md#prepare-release-intent)
  for each user-visible package change (CLI and affected extensions
  independently, lowest fitting bump, short user-facing summary) and
  check `pnpm exec changeset status`. Website, CI, contributor-only
  work and version PRs do not need a changeset.
- Report commit hashes and subjects.

## Pull requests, subagents and CI

- Start isolated PR work in a separate branch or worktree from the
  intended base `HEAD`. When delegating, pass the issue, scope,
  relevant files and decisions; leave publication to the coordinator.
- Before opening a PR, compare the reviewed diff with the requested
  outcome (`Fixes #N` only when merging fully resolves it; otherwise
  link `#N` and list remaining work). Push, verify the remote head,
  and include user outcome, evidence for the exact revision,
  limitations and release impact in the PR description.
- Check CI with `gh pr checks NUMBER` and
  `gh run view RUN_ID --log-failed`, matching SHA, attempt and
  [path filters](../../../.github/workflows/ci.yml) (a skipped job is
  not a pass). Reproduce failures locally rather than retrying
  blindly.
- After merge, confirm the merge SHA, switch back to `main` if clean
  and pull with `--ff-only`. Merging is not permission to stage or
  publish npm packages.

## Issue triage and epics

- Keep triage read-only until the user decides. Read the issue and
  comments (`gh issue view <n> --json title,body,comments,state`),
  related PRs and the actual code path before commenting or planning.
- Separate observed failures (with `file:line`, trace or minimal
  offline repro) from plausible risks. Challenge oversized solutions
  against existing workflows, docs, snippets, skills or extensions.
  Lead with one clear recommendation, strongest evidence and
  trade-off.
- For epics, group children by verifiable outcome using native GitHub
  sub-issues, checklists and blocked-by links. Check off only verified
  criteria with linked revisions or public artefacts (keep private
  inputs out of public comments), and reconcile manual checklists with
  native child states from GitHub rather than past chat memory.
