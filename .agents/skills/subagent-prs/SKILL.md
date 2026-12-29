---
name: subagent-prs
# prettier-ignore
description: Use when delegating svarness issues, handling pull requests, checking CI or syncing after a merge.
---

# Subagent work and pull requests

## Delegating an issue

- Give each worker the issue, relevant files, agreed scope and any
  decisions already made. Identify other workers' areas of ownership.
- For an isolated PR, start a worktree from the intended base commit.
  Svarness uses the current `HEAD`, not uncommitted changes. Use the
  branch name reported by `agent_spawn`.
- Ask the worker to run `pnpm install`, follow the
  [repository checks](../../../AGENTS.md#checks) and commit with
  [commit-groups](../commit-groups/SKILL.md).
- Leave publication to svarness. Check the reported outcome before
  referring to a PR: the branch may have been kept locally instead.
  See [Landing a branch](../../../docs/agents.md#landing-a-branch).

## Reviewing and rebasing

- Compare the reviewed diff with the requested outcome. Use `Fixes #N`
  when merging resolves the issue. If it won't, explain what's missing
  before opening the PR. For an explicitly requested partial PR, link
  `#N` without closing it and list the remaining work.
- Report checks for the exact revision being published. If
  verification or CI exposes a problem, report it and follow
  [commit-groups](../commit-groups/SKILL.md#publish-the-reviewed-diff)
  before making or delegating any edits.
- When PRs overlap, land focused fixes before broad mechanical
  renames. Coordinate rebases with the branch owner. If the user has
  the branch checked out, add commits on top rather than rewriting it.

## Ship and follow up

- Check the base, worktree, staged changes and existing PR before
  editing. Use a separate branch for independent work. Rebase onto the
  refreshed base when requested; check the final diff again.
- For a requested PR, push the reviewed branch, verify the remote head
  and open one PR against the intended base. Include the user outcome,
  evidence, limitations and release impact. After a timeout, check the
  branch and existing PR before repeating the operation.
- Inspect `gh pr checks NUMBER` and `gh run view RUN_ID --log-failed`.
  Match the SHA and attempt. Check
  [CI](../../../.github/workflows/ci.yml) for the actual path
  classification and sparse checkout. A skipped job is not a passing
  test. For dashboard failures use the matching Playwright image and
  Node binary from the workflow.
- Reproduce a failing test by name, check related issues and compare
  isolated and full runs. If retrying a known intermittent failure,
  check the new run. A retry is not a fix.
- After a reported merge, confirm the merge SHA. If the checkout is
  clean and not in use, return to `main` and pull with `--ff-only`.
  Verify the resulting HEAD, [deployment](../site-deploy/SKILL.md)
  where applicable and [epic status](../epic-tracking/SKILL.md). A
  merge is not permission to stage or publish npm packages.
