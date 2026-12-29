---
title: Practical examples
description:
  Investigate a production regression, review a pull request with two
  agents, save a project skill, compare models and build a team
  command.
---

# Practical examples

A customer gets two receipts for one order. Support says the problem
started after yesterday’s deploy. Your team thought it had fixed this
months ago.

Try any of these requests in a
[live session](getting-started.md#start-your-first-session).
Substitute your own incident, branch and test command. The examples
that need an extension say which one.

## Investigate a production regression using earlier sessions

You remember a discussion about retries, but not the ticket number.
Open the workspace where you discussed it and ask:

> Customers are getting two receipts for one order. Search earlier
> sessions for `receipt`, `retry` and `duplicate` separately. What did
> we decide should happen if the mail service accepts a request but
> the worker times out? Find the original test and compare it with the
> code we shipped yesterday. Don’t edit anything.

Give the agent the deployed Git revision if it can’t identify it.
[Session search](sessions.md#search-earlier-sessions) looks in this
workspace, not your team’s chats or production logs. If the
conversation is on another machine, paste the decision or start from
Git history.

Check the sequence the test covers. A failure _before_ the mail
service accepts the request is different from a lost response _after_
it accepts it. Ask for the smallest test that distinguishes them:

> Add a regression test in `test/receipt-retry.test.mjs`. Use a fake
> mail service that accepts the first request but loses the response.
> Make it honour the real service’s rules for duplicate requests.
> Retry the same job and assert that only one receipt was delivered.
> Run the test and show the request and delivery counts. Don’t change
> the worker or send real mail.

Two requests can be fine. Two deliveries reproduce the bug. Once the
failure is clear, ask for the fix in a separate turn so you can
[replay just that edit](#check-whether-a-cheaper-model-can-fix-the-same-bug).

## Get two independent reviews of a pull request

With [Agents](official-extensions.md#agents-run-background-agents)
loaded, check out the proposed fix and make sure the target branch
(`origin/main` here) is up to date.

> Start two background agents. Give each the same diff,
> `git diff origin/main...HEAD`. Tell both that customers received
> duplicate receipts when the mail service timed out. Have them review
> independently without editing files or posting comments. One should
> trace what happens if two workers pick up the same job. The other
> should check whether the tests would catch a lost response after
> delivery. Wait for both reports before sharing findings. For each
> issue, give me the file and line, the sequence that triggers it and
> a way to reproduce it.

Open `/agents` to follow [both reviews](agents.md). If one reviewer
says the fix is safe and the other finds a race, ask the coordinator
for a test that pauses both workers just after they check whether a
receipt has already been sent. Does either worker see the other’s
write before it sends the email?

## Turn a recurring code review into a project skill

If you keep asking the same questions on every background job PR, save
the review criteria rather than the conversation. This works without
the Agents extension.

> Save a project skill called `review-retries` for reviewing changes
> to retryable jobs. Trace the side effect and where completion is
> recorded. Check a failure before the side effect, a lost response
> after it and two workers running at once. For each case, cite the
> test that covers it or describe the missing test. Review only. Don’t
> hard-code the receipt worker or this branch.

Check `.agents/skills/review-retries/SKILL.md` and type `/skills`. Try
the [saved skill](skills.md#use-a-skill-by-name) on a different pull
request:

> `/skill:review-retries Review the inventory import against origin/main.`

The review should now ask whether a retry could add the same stock
twice. If it’s still talking about email, edit the skill before
sharing it with your team.

## Check whether a cheaper model can fix the same bug

Use
[Workflows](official-extensions.md#workflows-replay-tasks-and-compare-models)
in a [trusted Git project](trust.md). Start from a session where the
main agent fixed the worker and the regression test already existed
before the fix. In a new message while the fix is still applied, ask:

> Save the worker fix as a replay called `receipt-retry`. Use
> `node --test test/receipt-retry.test.mjs` as the check. Show me
> which files were captured. Don’t run any trials.

Review the [saved case](workflows.md#save-a-replay) for secrets and
missing files. Then ask:

> Verify `receipt-retry`. Does the original worker fail because it
> delivers two receipts, not because a dependency is missing? If so,
> list my available models and preview a comparison of the current
> model and a cheaper one, three attempts each. Stop at the preview.

Check the model IDs and the six planned attempts. The next request
starts [paid trials](workflows.md#compare-two-models):

> Run that comparison. Show passes out of three, total cost and cost
> per passing attempt for each model. Flag any missing prices.

If one model costs half as much per attempt but passes only once while
the other passes three times, the cheaper model costs more per
success. Check another bug before changing your default.

## Build a team command for pre-merge checks

A skill helps a reviewer decide what to look for. If everyone needs to
run the same checks before merging, make those checks a command.

> Create a project extension in
> `.svarness/extensions/receipt-check.mts` that registers
> `/receipt-check`. When I invoke it, run
> `git diff --check origin/main...HEAD` and
> `node --test test/receipt-retry.test.mjs` in the workspace. Show
> each command’s exit status and any failures, even if the first check
> fails. Don’t edit files, commit or push when the command runs. Show
> me the extension before I load it.

Review the
[command implementation](custom-extensions.md#add-a-command) and
confirm the test uses a fake mail service. In a
[trusted workspace](installing-extensions.md#load-an-extension-automatically),
run `/reload`, check `/extensions` for errors, then try
`/receipt-check`. Compare the output with running both commands
yourself. Try it with and without the fix: the test result should
change even if the diff check passes both times.
