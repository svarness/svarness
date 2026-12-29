---
title: Software factories
description:
  Build a reusable agent team, test whether a reviewer helps on a real
  bug and save the approach as a project skill.
---

# Software factories

A software factory in svarness is a way to organise a team of
[agents](agents.md) around a repeatable task. You describe who does
what, what each agent hands to the next and how to check the result.
Save a [skill](skills.md) to reuse the instructions or a
[strategy](evals.md#compare-workflows) to test the team on a replay.

Install [Agents](agents.md) to run a team in chat. Add
[Workflows](workflows.md) to replay a task and compare teams.

For example, suppose your team often fixes pagination bugs. You can
save the team's instructions straight away, or run an experiment to
find out whether a second model reviewing each fix is worth the cost.

## Reuse a team without running an experiment

Ask in the main conversation:

> Save a project skill called `pagination-team`. When I ask for it,
> have one agent reproduce the bug and fix it. Pass its report to a
> second agent to check page boundaries and fix any remaining defects.
> Run the pagination tests yourself and report what passed. Just save
> the instructions for now.

Check `/skills` on the next turn. To put the team to work, ask:

> Use `pagination-team` to fix the duplicate item on page two.

The main agent coordinates the work. Watch the agents in `/agents`.
The [skill](skills.md#save-a-workflow) saves the instructions, not
running agents or their conversations. You can edit it in
`.agents/skills/pagination-team/SKILL.md`.

## Test whether a reviewer helps

A [replay](workflows.md#save-a-replay) is the task you hold constant.
A [strategy](evals.md#compare-workflows) is the team you want to test.
For this experiment, compare the same implementer with and without a
reviewer. You don't need the skill above.

### Save a bug with a failing test

For this example, start with a bug the main agent fixed directly in
this Git project, not a subagent's edit. In the same conversation,
send a new message with a test that failed before the fix:

> Save the page-two fix as a replay called `page-two`. Use
> `node --test pagination.test.mjs` as the check.

Review `.svarness/evals/page-two/` for secrets and missing files. Then
ask:

> Verify `page-two`. Does the test fail because of the duplicate item?

Verification runs project commands with [your permissions](trust.md),
without calling a trial model. If the test already passes or fails
because setup is incomplete, fix the replay before comparing teams.

### Choose the roles and preview the comparison

> Show me the configured models and any relevant results for this
> project. Don't start a trial.

Pick two model IDs from the list. Use them in place of `provider/fast`
and `provider/strong` below:

> Save a strategy called `page-review` with `provider/fast` as the
> implementer and `provider/strong` as the reviewer. Preview it
> against `provider/fast` alone on `page-two`, with three attempts per
> setup. Don't run it yet.

The [strategy file](workflows.md#optimize-a-workflow) lives at
`.svarness/strategies/page-review.json`. During an experiment, roles
run in order. Each starts a fresh conversation with the same working
files and the previous role's report. Only `implement` is required.
You can add a read-only `plan` before it, a `review` after it and a
`rescue` if checks fail. See
[how roles run](evals.md#compare-workflows).

### Run the experiment and keep the result

The preview shows the attempt count without making trial requests. The
next request starts paid model calls:

> Run that comparison. Show the pass rate, cost per pass and time per
> attempt for each setup. If there's a clear winner, save it as
> `page-fix`.

If neither setup wins clearly, no skill is written. A result on one
bug doesn't tell you whether a reviewer helps on other bugs. Try
another replay, or
[preview a simpler team](evals.md#try-a-simpler-version) to see what
changes when you remove a role or use a cheaper model.

## Use the result on a new bug

If `page-fix` was saved, ask “Use `page-fix` on the missing last
page.” The [saved skill](../packages/eval/src/strategy/adopt.ts) tells
the main agent how to coordinate the winning roles. It doesn't rerun
the experiment or guarantee the same result.

To use it without naming it each time, ask “Always use `page-fix` for
pagination bugs in this project.” That changes the
[project skill's description](skills.md#set-a-project-preference), not
your default model.

If the tools are missing, check
[F2 → Extensions](settings.md#extensions). Project skills need
[Project context](skills.md) turned on.
