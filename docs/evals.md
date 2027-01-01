---
title: Evals from the command line
description:
  Replay a task in a fresh workspace. Compare models, skills and teams
  by the checks they pass, time and cost.
---

# Evals

An eval case pairs a task and starting files with checks for success.
Use
[the built-in `svarness eval` command](../packages/eval/src/command.ts)
in your shell. The optional [Workflows extension](workflows.md) adds
`/eval` in chat, including
[saving a case from a session](#save-a-case-from-a-session).

## Run

[Add a case](#add-a-case) or use one you already have. Replace
`pagination` with its folder name and `provider/fast` with a
[model ID](providers.md#choose-a-model-and-save-a-default). Read the
case first: [setup and checks run as you](#run-on-your-own-project),
even without a model.

```sh
svarness eval verify --case pagination
svarness eval run --case pagination --model provider/fast --attempts 1 --preview
```

- [`verify`](../packages/eval/src/verify.ts) runs setup and checks
  with the starting files and an empty reply, without a model. Look
  for a check that fails for the reason you expect. If all pass, doing
  nothing already solves the case and `verify` exits non-zero. If the
  case folder includes `solution.patch` and/or `solution.reply.txt`,
  `verify` also runs an oracle pass in a second fresh workspace,
  applying `solution.patch` with `git apply --whitespace=nowarn` and
  passing `solution.reply.txt` via `SVARNESS_EVAL_REPLY`, and exits
  non-zero if any check fails.
- [`run --preview`](../packages/eval/src/experiment.ts) shows the
  setups, attempts and maximum agent turns. It runs no case commands
  and calls no models.

_Removing `--preview` makes real provider requests that can cost
money._ Each turn can make several requests. Start with one attempt:

```sh
svarness eval run --case pagination --model provider/fast --attempts 1
```

## Run on your own project

The [CLI](../packages/eval/src/eval/command.ts) uses the current
folder as the project unless you pass `--workspace dir`. By default it
reads `.svarness/evals/` there and writes
`.svarness/eval-results/<time>.json`. Consider adding the results
folder to `.gitignore`. Explicit `--cases dir` and `--out file` paths
are relative to where you started the command, not `--workspace`.
`--suite NAME` labels the run’s events. It defaults to the name of the
cases directory and does not select cases.

Setup, checks and model commands run as you. Inspect them first. For
cases inside the project, verify and live runs check
[project trust](trust.md). Use `/trust` in chat, or pass `--approve`
to trust the project or `--no-approve` to withhold trust for this
invocation only.

### Compare models in one run

```sh
svarness eval run --case pagination --model provider/fast --model provider/strong --attempts 3
```

- Repeat `--case` for several cases or omit it for all cases. The
  [runner](../packages/eval/src/run.ts) runs attempts one at a time,
  grouped by setup, then case. The default is three attempts per case
  per setup.
- Repeat `--model` for distinct models. The
  [model loader](../packages/eval/src/live.ts) ignores
  `SVARNESS_MODEL` and checks
  [provider credentials](providers.md#connect-a-provider) for all
  models before the first attempt. `--thinking level` sets the default
  thinking level.
- `--rounds N` limits tool rounds per turn. `--timeout seconds`
  applies separately to each turn, setup command and check. See
  `svarness eval --help` for defaults.
- `--keep` prints and keeps the temporary directories for inspection.
  For a Git worktree, the runner prints the command to remove it.

## Add a case

Create `.svarness/evals/pagination/fixture/page.cjs` with a bug:

```js
module.exports = (page, size) => page * size;
```

Next to `fixture/`, save this as
`.svarness/evals/pagination/case.json`:

```json
{
	"prompt": "Fix page.cjs so page numbers start at 1 and offsets start at 0.",
	"checks": [
		{
			"name": "page two starts after one page",
			"argv": [
				"node",
				"-e",
				"require('node:assert/strict').equal(require('./page.cjs')(2, 10), 10)"
			]
		}
	]
}
```

[Verify the case](#run). The check expects `10` but the starting
function returns `20`. Each attempt gets a fresh copy of `fixture/`.
The [case loader](../packages/eval/src/cases.ts) requires one or more
checks with distinct names and exactly one starting point: `fixture/`
or `base`.

### Start from a Git commit

Instead of copying a whole project into `fixture/`, use a commit
available in the workspace repository. Replace `<sha>` and omit
`patch` if you don't need uncommitted changes:

```json
{
	"prompt": "Fix the failing test without changing it.",
	"base": { "commit": "<sha>", "patch": "start.patch" },
	"checks": [{ "name": "tests pass", "argv": ["node", "--test"] }]
}
```

The [runner](../packages/eval/src/run.ts) creates a detached Git
worktree, applies the patch from the case folder at the repository
root, then works in the project's subfolder if applicable. It removes
the worktree after the attempt unless you pass `--keep`.

### Install dependencies before a turn

Put commands in `setup` in `case.json`. To run them before every
case's own setup, put them in `.svarness/evals/defaults.json` instead:

```json
{ "setup": [["pnpm", "install", "--frozen-lockfile"]] }
```

[Setup](../packages/eval/src/run.ts) runs in order in the temporary
workspace. A failing command prevents the model turn. A live run
records the error and still tries the checks.

### Check files or the reply

Each [check](../packages/local/src/check.ts) runs `argv` directly in
the temporary workspace, without a shell. Exit code zero passes. To
check a fix independently of tests the model can edit, put a script in
the case's `checks/` folder and read the attempted solution from the
current working directory.

The runner [expands paths](../packages/eval/src/check-tokens.ts) in
check arguments, not in setup:

- `{case}` is the original case folder. For example,
  `["node", "{case}/checks/verify.cjs"]` runs your script.
- `{bin}` is the project's `node_modules/.bin`, so
  `["{bin}/tsc", "--noEmit"]` can use the project's compiler.
- `{checks}` points to the bundled scripts. For example,
  [`changed-files.js`](../packages/eval/checks/changed-files.ts)
  rejects unexpected paths in Git status and
  [`lines-equal.js`](../packages/eval/checks/lines-equal.ts) compares
  a file's list of items in any order.

To check the model's reply rather than a file it edited, use
[`file-text.js`](../packages/eval/checks/file-text.ts) with `--reply`:

```json
{
	"name": "mentions pagination",
	"argv": [
		"node",
		"{checks}/file-text.js",
		"--reply",
		"--has",
		"pagination"
	]
}
```

`file-text.js` also accepts a filename instead of `--reply` and
`--lacks` for unwanted text. A custom check can read the reply from
the file named by `SVARNESS_EVAL_REPLY` in its environment.

## Save a case from a session

Use `/eval save` in chat with the
[Workflows extension](workflows.md#save-a-replay) after a reply
finishes in a Git project with at least one commit. List turns with
recorded edits still applied, then use a number from the list:

```text
/eval turns
/eval save fix --turn 2 -- node --test
```

The [saved case](../extensions/workflows/src/save.ts) goes in
`.svarness/evals/fix/`. Omit `--turn 2` for the latest eligible turn.
Quote arguments containing spaces. Saving doesn't run the command. If
you omit it, [add a check](#check-files-or-the-reply) before running.

### Review the saved starting files

_Read `case.json` and any `start.patch` before sharing or running the
case._ Untracked files that Git doesn't ignore, including secrets, can
appear in full. Run `svarness eval verify --case fix` to check that
the original failure still occurs.

The case uses the selected message and
[reconstructs the starting files](../packages/eval/src/case/start-patch.ts)
by reversing recorded edits against the current checkout. Shell writes
and later commits can change the result. Earlier chat and attachments
aren't included.

## Try a skill

Compare a plain run with one using a
[saved workflow](skills.md#save-a-workflow). If capturing a task from
chat, save the case before asking the model to write the skill, since
that also changes files.

```sh
svarness eval run --case pagination --model provider/fast --out baseline.json
svarness eval run --case pagination --model provider/fast --skill check-fix --out candidate.json
svarness eval compare baseline.json candidate.json
```

The [skill loader](../packages/eval/src/skill.ts) reads one visible
skill in [discovery order](skills.md#where-it-reads) from the current
project or personal folders, even when replaying an older commit. It
adds that file's text to every prompt, not supporting files or chat
history. A missing or hidden skill stops the run before model access.
Results identify the skill by name and SHA-256.

To compare two versions, use `--skill` on both runs and edit the skill
between them. Keep the other
[comparison inputs](#compare-a-harness-change) the same.

## Compare workflows

Compare a single model with a sequence of roles. Save the
[example strategy](workflows.md#optimize-a-workflow) as
`.svarness/strategies/bug-team.json` with your model IDs. Preview the
number of turns, then remove `--preview` to run:

```sh
svarness eval run --case pagination --model provider/fast --strategy .svarness/strategies/bug-team.json --attempts 1 --preview
```

Repeat `--strategy` or `--model` for more setups, each with a distinct
name. For the same experiment in chat, see
[testing a reviewer](software-factories.md#test-whether-a-reviewer-helps).

### Choose roles and tools

Each [strategy step](../packages/eval/src/strategy/schema.ts) has a
`role`, `model` and optional `instructions` and `thinking`. Use each
role at most once, in this order:

1. `plan` (optional) is read-only. Omit `tools`.
2. `implement` does the task. Set `skill` at the top of the strategy
   instead of passing `--skill` with `--strategy`.
3. `review` (optional) can fix defects.
4. `rescue` (optional) runs only if checks finished and some failed.
   It gets failed check names, not check output. Checks run again
   after repair.

[Each role](../packages/eval/src/strategy/turn.ts) gets a new
conversation, the same files, the task and the preceding role's
report. Except for `plan`, `tools` defaults to `full`; `edit` omits
shell access. Turn limits apply separately to each role.

### Try a simpler version

Add `--optimize` to test the original strategy alongside versions that
each remove one optional role, skill, instruction block or role's
shell access. `--cheaper provider/model` also substitutes that model
in one role at a time. [Preview the variants](#compare-workflows)
first: each adds attempts.

Add `--save-best pagination-helper` to save the
[winner](#read-the-results) as
`.agents/skills/pagination-helper/SKILL.md`. No clear winner means no
file. Existing skill folders aren't overwritten. Ask “Use
pagination-helper on this bug.” The
[saved instructions](../packages/eval/src/strategy/adopt.ts) describe
how to delegate each role or use the roles as a checklist when
delegation isn't available. They don't change the default model.

### Resume after a failed tool round

Add `--checkpoints retries` to `run` to create a new directory outside
the source suite. The first round with a tool error in each attempt
triggers a snapshot, even if the model later recovers. If
`checkpoint-0001` was saved, inspect it and try another model:

```sh
svarness eval verify --cases retries --case checkpoint-0001
svarness eval run --cases retries --case checkpoint-0001 --model provider/other --attempts 1
```

The new case includes text files, the task, failed tool names and
checks. It doesn't replay setup, the transcript or external effects.
[Capture](../packages/eval/src/replay/checkpoint.ts) supports fixtures
and Git-root cases without `{case}` check arguments. It skips links,
ignored untracked files and some sensitive paths. Binary files,
detected secrets or size limits can prevent capture. Treat the files
as private.

## Read the results

The [summary](../packages/eval/src/results.ts) prints one row per
model or strategy. The JSON file records each attempt's checks, usage,
duration and any `error`. For a strategy, `model` is its name and
`steps` lists the models and usage for roles that ran.

- `all-pass` is the share of attempts where every check passed.
  `pass@k` is the share of cases with at least one passing attempt,
  and `pass^k` is the share of cases where every attempt passed.
  `checks` is the share of individual checks passed across attempts.
  Look at `errors` separately: checks can pass even after a turn
  error.
- `rounds`, `sec`, `input tok`, `output tok` and `cost` are means per
  attempt.
- `cost/pass` divides total reported cost, including failed attempts,
  by all-pass attempts. A dash means no passes or a missing or
  nonpositive cost for an attempt or role.

In chat, `/eval recommend [case]` reads the
[latest matching comparison](../packages/eval/src/replay/advice.ts)
without running another trial.

## Compare a harness change

Run the same task before and after a change, keeping models, cases,
checks, thinking and attempt counts fixed. Use `--out` to give each
run a different filename, as in [Try a skill](#try-a-skill).

```sh
svarness eval compare baseline.json candidate.json
```

The [comparison](../packages/eval/src/results.ts) matches model or
strategy names across files and lists unmatched names separately.
`better` or `worse` reflects the all-pass rate, with check rate as the
tiebreaker. Tokens and cost appear alongside those rates.

The [suite hash](../packages/eval/src/experiment.ts) covers prompts,
setup, checks, base commits/patches and files inside each case's
`fixture/` and `checks/` folders, while excluding oracle files
(`solution.patch` and `solution.reply.txt`). Keep external commands
and dependencies consistent across runs.

## Trace a run

In [Observability → Evals](observability.md#eval-runs), expand a case
and choose _View trace_ beside an attempt. Use `--db file` to keep a
run in a separate database.
