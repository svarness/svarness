# svarness — Svelte + Harness

![svarness: a terminal coding agent built with Svelte and OpenTUI](assets/readme-hero.png)

[![CI](https://img.shields.io/github/actions/workflow/status/svarness/svarness/ci.yml?branch=main&label=CI)](https://github.com/svarness/svarness/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/svarness)](https://www.npmjs.com/package/svarness)
[![npm downloads](https://img.shields.io/npm/dm/svarness)](https://www.npmjs.com/package/svarness)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 26.4+](https://img.shields.io/badge/node-26.4%2B-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Svelte 5](https://img.shields.io/badge/Svelte-5-ff3e00?logo=svelte&logoColor=white)](https://svelte.dev)

_Yes, another coding harness._

svarness is an open-source, extensible AI coding agent for the
terminal, built with Svelte and OpenTUI.

Ask it to fix a bug, inspect the diff and run your tests. Then ask
about the work you just did, in the same conversation:

- _Could a cheaper model have fixed that bug?_
  [Replay the task](docs/workflows.md) with different models against
  the same tests.
- _Did the second agent help?_
  [Compare a solo run with a team](docs/software-factories.md) that
  includes a reviewer. See what passed, how long it took and what it
  cost.
- _What should we do next time?_ Save the winning team’s approach as
  an editable [project skill](docs/skills.md) you can review and
  commit.

[Watch the reviewer comparison](https://svarness.com/?demo=workflows#showcase)
or try the offline tour below.

## Install and run

svarness runs on [Node.js](https://nodejs.org) 26.4 or later
(OpenTUI's native renderer uses `node:ffi`; the `svarness` command
starts Node with the flag it needs). Run it from npm in the project
you want to work on:

```sh
npx svarness@latest         # or: npm install -g svarness && svarness
npx svarness@latest --demo  # the offline guided tour, no account
npx svarness@latest --help
npx svarness@latest docs "voice input"  # search the bundled guides
```

The workspace is the current directory; pass `--workspace DIR` to work
elsewhere. In a live session, svarness opens `/login` if you need
credentials, then `/model` if you need a model. Press Esc to skip. Use
`/model default` to save your choice for new sessions
([providers](docs/providers.md)).

Start with `svarness "Explain this project"`, print one reply with
`svarness -p "Review my changes"`, or pick a saved chat with
`svarness --resume`. See
[command-line prompts](docs/getting-started.md#command-line-prompts)
for pipes and JSON output.

_Migrating from `/web`:_ For the last release with the browser twin,
run `npx svarness@0.12.0` and type `/web` in the terminal.

From source
([github.com/svarness/svarness](https://github.com/svarness/svarness)),
pnpm is the package manager and Vitest (through Vite+) the test
runner:

```sh
git clone https://github.com/svarness/svarness.git
cd svarness
pnpm install --frozen-lockfile
pnpm run start                # same flags, e.g. pnpm run start --demo
```

## Install extensions

Want agents to talk to each other? In a live chat, across workspaces?
ask:

> Install Agents so two agents can message each other. Add
> Collaboration so I can join a shared room.

Run `/reload`, then `/extensions` to check both packages loaded. Ask
svarness to start two reviewers. Open `/room review` and use
`/room invite` to add them.

[Browse official extensions](https://svarness.com/extensions) for
[Git](docs/git.md), [SQLite Explorer](docs/sqlite-explorer.md),
dictation, code navigation, MCP servers, sandboxes, questions or
replays. Extensions are optional and install for every workspace by
default. Ask for “this project only” to limit the installation.

## Features

### Working with code

- Ask for a change, open the [diff](docs/file-edits.md) in the reply
  and click a command to follow its output. Type `/` to browse
  [commands](docs/commands.md). Choose
  [Review diff](docs/diff-review.md) to browse recorded edits beside
  chat without an extension.
- [Find files and folders with `@`](docs/mentions.md) or attach
  [images](docs/images.md). Ctrl+G previews a file, Enter inserts its
  path.
- Run [shell commands](docs/shell.md) with `! git status` to share the
  result with the model or `!! git status` to keep it local.
- [Dictate a message](docs/talk.md),
  [queue it with Enter](docs/queue.md) or redirect the current task
  with Ctrl+Enter.

### Interactive replies and live views

- Ask which tests took the longest. The model can build a
  [custom view](docs/views.md) from your results, right in the reply.
- Pin a [live widget](docs/widgets.md) to watch a file or Git status
  change, even after the reply ends.
- Replies can include
  [charts, trees and progress bars](docs/components.md) or
  [a choice for you to make](docs/ask-user.md).

### Agents and orchestration

- [Background agents](docs/agents.md) report through a team mailbox.
  Use `/agents` to open an agent's conversation and watch it live.
  [Rooms](docs/agents.md#rooms) let you message a group of agents and
  live sessions with `/room @all`. Follow threads with `/room history`
  and track [shared decisions](docs/agents.md#shared-plan) with
  `/room plan`.
- Give agents separate Git worktrees or run them in
  [Docker Cloud or Daytona sandboxes](docs/sandboxes.md).
- [Search past sessions](docs/sessions.md) or
  [type `@`](docs/mentions.md) to message a live session or agent.

### Replays, evaluations and workflow optimisation

- Ask “Could a cheaper model do this?” to check saved results without
  starting a paid trial. [Save a replay](docs/workflows.md) with a
  test that fails before the fix.
- [Compare models and teams](docs/evals.md) by pass rate, cost per
  pass and time per attempt. Try removing a step or swapping one
  role’s model. Live trials use your provider account and can cost
  money.
- [Save a team as a project skill](docs/software-factories.md) and
  type `/skill:` followed by Tab to choose a skill by name.

### Extending svarness

- [Browse official extensions](docs/official-extensions.md) or
  [install and manage extensions](docs/installing-extensions.md) for
  one project or every project.
- [Write your first extension](docs/custom-extensions.md). Use the
  [extension API](docs/extension-api.md) for commands, tools, prompts,
  composer keys, attachments, settings, themes or sandbox providers.
- Connect [MCP servers](docs/mcp.md) and give the model access to
  [language-server diagnostics, definitions and references](docs/lsp.md).
- [Project trust](docs/trust.md) controls whether a project can add
  MCP servers or load its own extensions.

### Observability and control

- Inspect [usage and telemetry](docs/usage.md) or open the
  [read-only dashboard](docs/observability.md) with `/observability`.
  Use `/observability tui` for the live terminal trace.
- [Undo, rewind or branch](docs/undo-rewind-branch.md) from a previous
  turn, or use `/fork` to continue from the latest reply in a new
  session.
- Adjust [thinking levels](docs/thinking.md) and the
  [context window per model](docs/settings.md#context-and-compaction).
  [Compaction](docs/compaction.md) summarises older turns as context
  fills up. The [context sidecar](docs/context-sidecar.md) keeps
  oversized tool output available for inspection.

## Try it without a model account

```sh
npx svarness --demo        # from source: pnpm run start --demo
```

A guided tour in a temporary workspace with a scripted model. Only the
model is simulated: files, edits, widgets, views, the context sidecar
and storage are real. It opens with a welcome that lists the steps;
type a step's phrase, its number or `next`. Steps are defined in
[packages/app/src/demo/tour.ts](packages/app/src/demo/tour.ts).

## Reference

- Keys: [docs/keys.md](docs/keys.md)
- Commands: [docs/commands.md](docs/commands.md)
- Settings (F2), including Reduce motion, prompt switches, personal
  role and themes: [docs/settings.md](docs/settings.md)
- Shell: [docs/shell.md](docs/shell.md)
- All pages: [docs/](docs/)

## Safety

For deployment and security reviews, see the
[evidence index](https://github.com/svarness/svarness/blob/main/security/README.md).

Live chat sends conversation history and tool results to the model.
Local tools read and write files as you.
[Shell commands](docs/shell.md) inherit your environment, including
credentials. To avoid printing values, use `pnpx nopeek list` for key
names or `pnpx nopeek run` to pass selected keys to a command. Check
what the command prints.
[Extension hooks](docs/extension-api.md#handle-tools-and-results) can
block calls or redact results before the model sees them. Log
redaction alone does not change what the model receives.

## Layout

The [terminal](apps/terminal) runs conversations through
[core](packages/core) and connects services through
[app](packages/app). [Domain](packages/domain/src/index.ts) defines
the shared contracts and limits. [Rules](packages/rules/src/index.ts)
makes decisions over those values without a renderer, database or
model. For example, the terminal and [dashboard](apps/web) use the
same time range calculation. Package boundaries are enforced by
`pnpm run check`; see [AGENTS.md](AGENTS.md). The published package is
built by [build.ts](apps/terminal/build.ts); see
[docs/releases.md](docs/releases.md) for publishing. See
[how the terminal loads extensions](docs/extensions.md).

For a full checkout,
[install the packed CLI for extension type checks](extensions/README.md#check-types-in-the-workspace)
before running the root formatter or linter.

```sh
pnpm run format                   # apply Vite+ formatting and lint fixes
pnpm run check                     # lint, format, types and repo checks
pnpm run test                      # offline, all workspace packages
pnpm run test:tool-parity          # offline regression tests for tool access and defaults
```

`pnpm run test:mutation` runs Stryker separately from the normal
suite. It downloads the runner on first use. The
[mutation config](stryker.config.json) selects application, package
and repository check sources. It excludes test support and files where
instrumentation breaks Vite imports, Svelte rune placement or template
parsing.

The [Vitest workers](tools/vitest/mutation.ts) use temporary home and
XDG directories and ignore `SVARNESS_DB_PATH`. This isolates user
settings, not arbitrary filesystem access. Use a disposable
environment for a broad run. To check the setup or focus on one area:

```sh
pnpm run test:mutation --dryRunOnly
pnpm run test:mutation --mutate packages/core/src/queue.svelte.ts \
  --testFiles packages/core/src/queue.test.ts
```

A surviving mutation means the selected tests still passed with that
change. The JSON report is in `reports/mutation/mutation.json`.

The original read-only prototype is at commit `cef146a`.
