---
title: Evals from the command line
description:
  Measure a harness change over repeated runs, per check and per
  model.
---

# Evals

Run [`svarness eval`](#run-on-your-own-project) in your shell with the
core CLI. You don’t need an extension to run a saved case.

The `/eval` command in chat comes from the optional
[Workflows extension](workflows.md). Use it to save a task from a
session or compare models.

In the Svarness repository, `pnpm run eval` runs the
[developer benchmarks](#suites). The `improve` command is only
available there.

_Real runs call your model providers and bill your account._ Each run
is a full tool loop with several model requests, and there is one run
per case, attempt and model. Start with one case, one attempt and a
cheap model.

## Run

```sh
pnpm run eval run --model <provider>/<cheap-model> --model <provider>/<strong-model>
```

- `--model provider/model`: the form `SVARNESS_MODEL` takes. Repeat it
  to compare models; `SVARNESS_MODEL` itself is ignored here.
  Credentials are the ones svarness already has: its `/login` store or
  the provider's API key variable. A model with no credentials stops
  the run before any request is made.
- `--attempts N`: attempts per case and model, default 3.
- `--case name`: run only this case; repeat for several.
- `--cases dir`: a different directory of cases, default
  `tools/benchmarks/cases/tuning` (`.svarness/evals` for
  `svarness eval`). `--cases tools/benchmarks/cases/held-out` runs the
  held-out suite (see Suites).
- `--out file`: results file, default `eval-results/<time>.json`
  (git-ignored; `.svarness/eval-results/<time>.json` for
  `svarness eval`).
- `--workspace dir`: the project folder, default where the command
  started. A `base` case is checked out from its git repository.
- `--rounds N` and `--timeout seconds`: limits for one turn, defaults
  in `packages/eval/src/run.ts`.
- `--thinking level`: the thinking level for every model.
- `--keep`: keep each run's temp directory to see what the model left.
  A `base` case's directory is a git worktree registered in the
  project's repository, so a kept one stays listed there; each kept
  path is printed with `git worktree remove --force <path>` to remove
  it (`git worktree prune` after deleting the folder by hand).

Each run copies the case's fixture to a fresh temp directory and sends
the prompt through the conversation loop in `packages/core` with the
model from `packages/model`, the workspace tools and shell from
`packages/local`, with no UI (`packages/eval/src/run.ts`). Commands
the model runs there are real commands run as you. Then each check
runs in that directory. A turn that throws, or runs past the round
count or time limit, is recorded in the run's `error` and its checks
still run on what it left.

Runs go one at a time, models in the order given.

## Run on your own project

```sh
svarness eval run --model <provider>/<model>
svarness eval compare .svarness/eval-results/a.json .svarness/eval-results/b.json
```

No UI starts. The command is `packages/eval/src/command.ts`; `run` and
`compare` take the options above, except that the defaults point at
the project (the folder it was started in, or `--workspace dir`):

- Cases: `.svarness/evals/`, one folder per case, laid out as in Add a
  case. `--cases dir` names another.
- Results: `.svarness/eval-results/<time>.json`. Git-ignore that
  folder.
- `{checks}` in a check's argv is the shared scripts, shipped in the
  package as `dist/eval-checks/`; `{bin}` is the project's
  `node_modules/.bin`.
- Each attempt runs in a temp directory, from a `fixture/` folder or
  from a commit of the project (see Add a case, `base`).

A case's `setup` and `checks` are commands that run as you. For cases
under the project, the CLI checks [trust](trust.md) through
`decide_trust` in `packages/model/src/trust.ts`: `--approve` or
`--no-approve`, then a saved decision for the folder or its closest
parent (`/trust`), then the Project trust setting (F2). Undecided
means the command stops and says so, as it has no question to ask.

From the project root, `--cases tests` checks trust. The root itself
(`--cases .`), directories outside it and relative paths beginning
with `..` (even `--cases ..notes`) need no decision. See
[the CLI check](../packages/eval/src/eval/trust.ts) and
[eval paths](../packages/eval-case/src/paths.ts).

## Try a skill

`--skill <name>` adds one [saved workflow](skills.md#save-a-workflow)
to every case prompt. To capture the original task, use `/eval save`
before asking the model to write the skill: saving a skill is itself a
file change. Add checks to the case, then try both versions:

```sh
svarness eval run --case empty-search --model provider/model --out baseline.json
svarness eval run --case empty-search --model provider/model --skill check-fix --out candidate.json
svarness eval compare baseline.json candidate.json
```

Both runs bill the provider. Repeat `--model` on each run to try more
models. To test a shorter procedure, run both sides with `--skill`,
editing the skill between runs. Keep the case, checks, models,
thinking level and attempt count the same. For a skill comparison,
`compare` rejects different models, case names, check names or attempt
numbers. New files also record a hash of the case prompts, setup,
starting commits and check arguments. Changes inside fixtures, patch
files and external scripts are not detected.

The runner reads the named skill once from the project and personal
folders in [discovery order](skills.md#where-it-reads). A missing or
hidden skill stops the run before model access. It sends the file text
to each model, even for a case based on an older commit. The results
identify the skill by name and SHA-256, not its contents. Only the
selected file is added: no support files, chat history, extensions or
team tools. Use a self-contained skill for this comparison
(`packages/eval/src/skill.ts`).

## Compare workflows

For a worked example in chat, see
[Software factories](software-factories.md#test-whether-a-reviewer-helps).

Start with an existing case and a plain model. Save the
[example strategy](workflows.md#optimize-a-workflow) as
`.svarness/strategies/bug-team.json` and replace the model IDs with
ones from `/model`:

```sh
svarness eval verify --case pagination
svarness eval run --case pagination --model provider/fast --strategy .svarness/strategies/bug-team.json --attempts 1 --preview
```

`verify` runs setup and checks on the starting files with an empty
reply and no model. If all pass, the case cannot distinguish a fix
from doing nothing. Check setup and command errors before spending.
`--preview` prints the experiment size and roles without running
commands or calling providers. Remove it to run the comparison.

- Repeat `--strategy` or `--model` to compare more setups. Use a
  different name for each. Strategy and skill names use lowercase
  letters, digits and single hyphens. An optional top-level `skill`
  supplies the implementer's instructions instead of `--skill`.
- Each role gets a fresh conversation, the same attempt's files, the
  task and the preceding agent's report. In order: optional `plan`
  (read only), `implement`, optional `review` (can fix defects), then
  optional `rescue` (only after failed checks). Rescue sees failed
  check names, not verifier output. The checks run again after repair.
- Each step takes a `model` and optional `instructions`, `thinking`
  and `tools`. Except for `plan`, `tools` defaults to `full`; `edit`
  excludes shell access. Round and time limits apply per role.
  [Strategy format](../packages/eval/src/strategy/schema.ts) •
  [execution](../packages/eval/src/strategy/turn.ts).

### Try a simpler version

Add `--optimize` to a strategy run. It measures the original and
variants that each remove one optional role, skill, instruction block
or shell tool. `--cheaper provider/model` also substitutes that model
in one role at a time. Preview first: each variant adds attempts.
Revise the JSON or the [checks](#add-a-case) to try other changes.

Add `--save-best pagination-helper` to write an editable project skill
for the sole passing setup or the cheapest clear winner. No winner
means no file. Existing skill folders are not overwritten. Ask “Use
pagination-helper on this bug.” The
[saved instructions](../packages/eval/src/strategy/adopt.ts) tell the
model to delegate each role in order or, if delegation is unavailable,
use the roles as a checklist. No default changes. Test on another task
before relying on a small difference.

### Resume after a failed tool round

`--checkpoints path` asks a run to create a new suite directory. The
first round with a tool error in each attempt saves a case, even if
the model later recovers. Inspect the files, then try another model:

```sh
svarness eval verify --cases path --case checkpoint-0001
svarness eval run --cases path --case checkpoint-0001 --model provider/other
```

A fresh conversation starts from the copied text files, task and
failed tool names, not the old transcript. Setup and earlier tool
calls are not replayed. Shell side effects outside the copy and
external services are not restored. Treat snapshots as private.
[Capture](../packages/eval/src/replay/checkpoint.ts) supports fixtures
and Git-root cases without `{case}` check arguments. It skips links,
ignored untracked files, dependency directories and common secret
files. Binary files, detected secrets and oversized trees can prevent
capture; the attempt continues.

## Suites

The benchmarks in `tools/benchmarks/cases` are not part of the
published CLI. For those suites only,
[the developer CLI](../tools/benchmarks/src/suite.ts) expands these
shortcuts before the runner validates each case:

- `"template": "typescript"` copies
  `tools/benchmarks/fixtures/typescript` into the workspace first.
  Files in the case's `fixture/` override those defaults.
- `"setup": "git"` commits the starting files so checks can detect
  changes.
- A string in `checks` names a shared command. See
  [fix-failing-test](../tools/benchmarks/cases/tuning/fix-failing-test/case.json)
  for an example.

For project cases use the explicit commands in
[Add a case](#add-a-case).

The cases are split in two directories, and each is a suite (`--suite`
defaults to the directory's name):

- `tools/benchmarks/cases/tuning`: what `pnpm run eval run` runs. Use
  it while developing a harness change.
- `tools/benchmarks/cases/held-out`: not run while developing. Run it
  once, before adopting a change, with the same models and attempts as
  its baseline on `main`:

```sh
pnpm run eval run --cases tools/benchmarks/cases/held-out --model <provider>/<model> --out eval-results/held-out-candidate.json
```

Adopt the change only if the held-out comparison agrees with the
tuning one (`pnpm run eval compare`). A gain on the tuning suite alone
may only fit the cases it was tuned on. Put a new case in `tuning`,
and move one to `held-out` only before any change has been tuned
against it.

## Add a case

A case is a folder in `tools/benchmarks/cases/tuning` or
`tools/benchmarks/cases/held-out` for a built-in benchmark, or in
`.svarness/evals/` of your project:

```
cases/<name>/
	case.json
	fixture/        the files the model starts from (or "base" in case.json)
	checks/         optional: scripts the checks run, out of the model's sight
	start.patch     optional: with "base", applied after checkout
cases/defaults.json optional: setup every case runs first
```

`case.json`:

```json
{
	"prompt": "What the user asks.",
	"setup": [["git", "init", "-q"]],
	"checks": [
		{ "name": "tests pass", "argv": ["node", "--test"] },
		{ "name": "old name gone", "argv": ["node", "-e", "..."] }
	]
}
```

- `base` replaces `fixture/` for a project that is too large to copy
  into every case and already has its history in git:

  ```json
  {
  	"prompt": "…",
  	"base": { "commit": "<sha>", "patch": "start.patch" },
  	"checks": [{ "name": "tests pass", "argv": ["pnpm", "test"] }]
  }
  ```

  `commit` is required: the attempt's directory is a detached
  `git worktree` of the workspace's repository at that commit, removed
  afterwards unless `--keep`. `patch` is optional: a file in the case
  folder, applied with `git apply` after checkout, for work that was
  not committed when the case was saved. A case has exactly one of
  `fixture/` and `base`; both or neither fails to load. A commit the
  repository does not have fails that case with an `error`, and the
  other cases run. The events name the project folder as the workspace
  (`prepare_workspace` in `packages/eval/src/run.ts`).

- `defaults.json` in the cases directory holds
  `{ "setup": [argv...] }` run before each case's own `setup`, for
  what every case needs, such as
  `["pnpm", "install", "--frozen-lockfile"]` (`load_cases` in
  `packages/eval/src/cases.ts`).
- Each check is one criterion: an argv list (no shell) run in the temp
  directory; exit code 0 passes. Prefer checks that cannot be met by
  editing the test: a second check that the tests are unchanged, or
  one that runs the code itself.
- `setup` is optional: argv lists run in order in the copy before the
  turn, for what a fixture cannot ship (a `.git` directory, so a check
  can see what the model changed). A setup command that fails ends the
  attempt with an `error`; the checks still run.
- In a check's argv, `{case}` is the case's folder (for `checks/` and
  `fixture/`, e.g. `cmp {case}/fixture/a.ts a.ts` for "left alone"),
  `{checks}` is `packages/eval/checks`, scripts shared by cases:
  `changed-files.js` (the tree differs from the setup commit only in
  the listed paths), `file-text.js` (a file or the reply has, and does
  not have, given words) and `lines-equal.js` (a file lists exactly
  the given items), and `{bin}` is the repository's
  `node_modules/.bin`. Checks run in a temp copy with no
  `node_modules`, so a check reaches the repository's tools through
  `{bin}`. Scripts in a case's `checks/` import the model's code from
  the working directory, not from `{case}` (`expand_tokens` in
  `packages/eval/src/check-tokens.ts`).
- To check TypeScript and lint in a project case, include these
  checks:

  ```json
  { "name": "types check", "argv": ["{bin}/tsc", "--noEmit", "-p", ".", "--typeRoots", "{bin}/../@types"] }
  { "name": "lint clean", "argv": ["{bin}/vp", "lint", "-c", ".oxlintrc.json", "--deny-warnings", "."] }
  ```

  Put `tsconfig.json` (strict), `.oxlintrc.json` and a `package.json`
  in the project case’s `fixture/` (`vp lint` needs a package to run
  in; there is no standalone oxlint binary in `node_modules/.bin`, so
  it is `vp`'s, the one `pnpm run lint` uses). `--typeRoots` points
  the copy at the repository's `@types/node`, for `node:test`. A case
  where the obvious change passes `node --test` but not these checks
  (`add-shape-variant`, `find-user-email`, `drop-unused-import`) shows
  a model that skipped them as a failed check. `report-to-named-path`
  has no TypeScript, so it has neither.

- `SVARNESS_EVAL_REPLY` in a check's environment is the path of a file
  holding the turn's reply text, kept outside the copy. Use it for
  questions answered in chat (`file-text.js --reply --has word`). The
  runner passes it to each check as that check's own environment
  (`env` in `run_check`, `packages/local/src/check.ts`), not through
  `process.env`.
- The fixture is never modified; it is copied for every attempt. A
  `base` case's worktree is made for every attempt too.
- Benchmark fixtures can fail intentionally. The repository's lint,
  type check and test discovery exclude them (`vite.config.ts`,
  `tsconfig.json`, `tools/vitest/projects.ts`).
- [Benchmark tests](../tools/benchmarks/src/cases.test.ts) run each
  case with a scripted solution and a bare reply. Add a reference
  answer in [solutions.ts](../tools/benchmarks/src/solutions.ts) for
  each new benchmark.
  [Check tests](../tools/benchmarks/src/checks.test.ts) cover
  individual assertions.

The cases cover what a user asks of the harness: fixing a vaguely
reported bug, writing to the path named, changing the right one of two
similar files, answering in chat without touching files, following a
repository's `AGENTS.md`, moving code between modules, answering a
question in a named file, fixing a failing command by creating the
data it needs, and changes where the tests pass but the type check or
lint can still fail.

## Save a case from a session

`/eval turns` lists turns with applied file edits. To replay a turn,
use `/eval save fix --turn 2 -- node --test`. This writes a case in
`.svarness/evals/fix/`, not a live undo. No check or model runs.
`/eval help` explains quoting: after `--`, whitespace separates
arguments unless inside single or double quotes. No shell expansion.

`/eval save [name]` without `--turn` picks the last eligible turn.
Without a check, add one to the saved case before running it. With no
name, one is made from the session name, or from the prompt. Workflows
[parses the save arguments](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/capture.ts)
and
[exports the selected turn](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/save.ts)
to the [evaluation library](../packages/eval/src/library/index.ts).
[Case files](../packages/eval-case/src/write-case.ts) use the same
format as the replay runner.

- `case.json`: `prompt` is that turn's message, `base.commit` is the
  repository's `HEAD` now and `base.patch` names `start.patch` if
  present. Add a check to `"checks": []` that fails at the start and
  passes after the work, for example
  `{"name": "tests pass", "argv": ["pnpm", "test"]}`.
- `start.patch` is what differed from `HEAD` when the turn began, as a
  patch `git apply` accepts at the repository's root: tracked changes
  and untracked files that are not ignored, with every change the
  session recorded for that turn and the later ones put back to the
  text before it (`start_patch` in
  `packages/eval-case/src/start-patch.ts`). The tree is built in a
  temporary index file, so the working tree and your index are not
  touched; git does write the blobs to its object database. Untracked
  files that are not ignored are copied into `start.patch` in full,
  such as a `.env` that is not in `.gitignore`; the result names them,
  and you should read the patch before committing the case. No
  `start.patch` is written when the tree matched `HEAD`. A workspace
  below the repository's root works: the patch's paths are from the
  root, and a run applies it there and works in the workspace's
  subfolder. `.svarness/evals/` is left out of the patch, so a second
  case does not carry the first.
- A `HEAD` that moved since the turn began (a commit made by you or by
  the model) is not detected: `base.commit` is the `HEAD` at save
  time, and the patch is taken from it, so the recorded edits are
  still put back and the case starts from that commit.
- Only file changes the session recorded (`edit_file`, `write_file`)
  are put back. What `run_command` wrote is not recorded, stays in
  `start.patch`, and the result says how many commands ran. A path
  outside the repository is left out and named. Images attached to the
  message are not saved.
- A repository-relative path starting with `..`, such as `..notes`, is
  [reported as outside](../packages/eval-case/src/paths.ts) even if
  tracked. Its recorded edit is not put back, so `start.patch` can
  contain the file as it is now.
- It refuses, naming the reason, when the workspace is not in a git
  repository, the repository has no commits, no turn changed files, a
  recorded change no longer has its starting text
  ([undo-rewind-branch](undo-rewind-branch.md)), or the
  [case name](../packages/eval-case/src/write-case.ts) is invalid or
  taken. During a reply, `/eval save` waits until the reply ends.
- `svarness eval run` rejects the case until you add a check to
  `case.json`. Use `--case other` to run a different case.
- The result names the folder and
  `svarness eval run --case <name> --model <provider/model>`. A run's
  directory has no `node_modules`: add install commands to the case's
  `setup`, or to `defaults.json`.

## Read the results

The console prints one row per model or strategy. The JSON file keeps
every attempt, including usage and time per role. The setup name in
`model` matches the strategy fingerprint for a team. `steps` lists the
actual model for each role that ran.

`/eval recommend [case]` reads the latest matching multi-setup file in
`.svarness/eval-results/` by start time. It compares the same named
checks and attempts, never pooling files. The optional case only
filters evals. Workspace history uses retained single-model turns and
excludes eval attempts. An unchecked turn is not a pass. See
[project advice](../packages/eval/src/replay/advice.ts) and
[workspace history](../packages/observability/src/model-history.ts).

- `all-pass`: share of runs where every check passed.
- `checks`: share of all checks, pooled across runs, that passed.
- `rounds`, `input tok`, `output tok`, `cost`: means per run. Cost is
  the provider's price as the model layer reports it (`RequestRecord`
  in `packages/domain/src/contracts.ts`).
- `cost/pass`: total cost including failed attempts divided by the
  number of all-pass attempts. A dash means no passes or an attempt
  with no positive cost. With multiple models the summary identifies
  the lowest reported cost among models passing every attempt without
  errors, when prices are available. It never switches your model.

Per run, the file has the case, attempt, model, each check's outcome,
`passed` (all checks), rounds, input, output, cache read and cache
write tokens, `cost_usd`, `duration_ms` and `error` (`results_schema`
in `packages/eval/src/results.ts`).

## Compare a harness change

Run the baseline on the current harness, change the harness, run again
with the same models, attempts and cases:

```sh
pnpm run eval compare eval-results/baseline.json eval-results/candidate.json
```

It prints each model's all-pass rate, check rate, tokens and cost
before and after. A model is better when its all-pass rate rose (the
check rate breaks a tie), worse when it fell. Adopt the change if no
model got worse; it is a clear win when every model got better. A gain
on one model only is a per-model setting or is dropped. With 3
attempts over 3 cases a single flip is one run in nine: repeat both
sides or add attempts before trusting a small difference.

## Improve the harness automatically

```sh
pnpm run eval improve --model fireworks/accounts/fireworks/models/deepseek-v4p1-flash \
  --confirm openai-codex/gpt-6.2-astra
```

svarness proposes a harness change and a gate decides whether to keep
it (`tools/benchmarks/src/improve/index.ts`,
`tools/benchmarks/src/improve/live.ts`):

1. Baseline: the tuning and held-out suites on `--model` (and the
   tuning suite on `--confirm`) in a detached git worktree of `--base`
   (default `main`).
2. Evidence: each failed tuning run's last tool calls and errors, read
   from its trace.
3. Up to `--rounds` (default 5) rounds. Each round makes a worktree on
   a new branch `improve/<run>-<n>` and runs one headless svarness
   turn there as the proposer (`--model`, or `--proposer`), given the
   evidence, the rejected changes so far, and
   `.agents/skills/harness-evals/SKILL.md`.
4. The gate, in the worktree, stopping at the first failed step: a
   change was made; `pnpm run check`; `pnpm run test`; the tuning
   suite on `--model` with more all-pass runs and no check passing
   fewer times (`tuning_gate` in `gate.ts`); the held-out suite not
   worse; the tuning suite on `--confirm` not worse.
5. The first change that passes is committed on its branch and opened
   as a pull request (`--local` keeps the branch and opens none). A
   dropped round's worktree and branch are deleted.

The summary goes to `eval-results/improve-<time>.md`: each round's
pattern, gate steps, cost, and the proposer's own tool errors and turn
errors (svarness problems found by dogfooding). Its sessions are in
the observability log under suite `proposer`. Cost counts `--model`
runs and the proposer; `--confirm` runs are not counted.

## Trace a run

Each attempt's tool calls and model requests are written to the
observability log (`packages/observability`, `docs/observability.md`),
redacted the same way as a live session's: likely secrets, and the
keys in the credential file (`packages/eval/src/observe.ts`). The
terminal's recording wrapper, `observe_model`, is shared from that
package.

- Default: the database svarness uses (see sessions, Storage), so the
  events sit beside your own sessions and any view over the log shows
  eval runs. `--db file` writes to that file instead, for a run you
  want to keep apart; the file is created with the same schema.
- Labels go in the `eval_runs` table, one row per attempt keyed by
  `session_id`: `eval_run_id` (one per `run` command), `suite`,
  `case_name`, `attempt` and `model`. A table, not event columns,
  because the labels belong to the session and repeating them on every
  event row would change the table every session writes. Join it to
  `events` on `session_id`. Rows are pruned with the events' age
  limit.
- `--suite name` sets the suite label; the default is the name of the
  cases directory.
- Each attempt has its own `session_id` (a UUID), stored in the run's
  record in the results file. Results files from before this have no
  `session_id`; `compare` reads them as before.
- The run's workspace in the log is the case's fixture directory (the
  project folder for a `base` case), not the temp directory.

```sh
sqlite3 ~/.local/state/svarness/state.db \
  "SELECT l.case_name, l.attempt, e.tool_name, e.error_text
   FROM events e JOIN eval_runs l USING (session_id)
   WHERE l.eval_run_id = '<id>' AND e.is_error = 1"
```

The run id is printed at the end of `run`.
