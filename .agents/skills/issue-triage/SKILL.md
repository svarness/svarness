---
name: issue-triage
# prettier-ignore
description: Use when assessing whether a svarness GitHub issue still warrants work, should change scope or can be closed.
---

# Triage an issue

Decide whether the problem is worth solving before planning the fix.
Keep triage read-only. A request to look at an issue is not a request
to implement it or change GitHub.

1. Read the issue and comments with
   `gh issue view <number> --json title,body,comments,state`. Check
   related issues, merged PRs and earlier sessions for decisions,
   reproductions and work that was tried but reverted.
2. State who does what, what they expect and what happens instead.
   Check the current path from the user action to the result. Compare
   each acceptance criterion with what shipped. A related PR or a
   working prototype alone does not establish completion.
3. Separate observed failures from plausible risks. Cite `file:line`,
   a report or a trace. When practical, reproduce the smallest case
   offline with disposable data. Compare expected and actual results.
   Say what remains unverified. A lack of reports is not proof that
   the problem cannot occur.
4. Challenge the proposed solution. Can the existing workflow handle
   it? What would the user lose? Weigh that against maintenance,
   compatibility and changes to isolation or permissions. Consider
   documentation, a snippet for reusable text, a skill for a procedure
   or an extension before changing the harness. Name any capability
   those alternatives cannot provide. For an experiment, ask what
   decision the result would change.
5. Recommend one outcome and explain why. Retain a demonstrated need,
   narrow an oversized solution, refresh stale evidence or split
   independently verifiable outcomes into an epic. If recommending
   closure, distinguish completed work, a duplicate and work not
   planned. Link the evidence or replacement issue.

Lead with the recommendation, the strongest evidence and the
trade-off. Wait for the user's decision before editing files or
GitHub. If asked to close an issue, explain the reasoning in a comment
and verify the final state and reason. For an epic, follow
[epic tracking](../epic-tracking/SKILL.md).
