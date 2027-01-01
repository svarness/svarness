---
title: Getting started
description:
  Check Node.js, run svarness without a global install, try the
  offline demo and make your first edit in the terminal.
---

# Getting started

The core harness can [edit files](file-edits.md),
[run commands](shell.md), show [charts and file trees](components.md)
and use [project skills](skills.md). You don’t need an extension for
your first session.

## Installation with npx and Node.js

The [svarness launcher](../apps/terminal/cli.ts) needs
[Node.js](https://nodejs.org/) 26.4 or later. Check the version in
your terminal, then run svarness without a global install:

```sh
node --version
npx svarness@latest --help
```

The launcher adds `--experimental-ffi` for the terminal renderer. If
you prefer a global install, run `npm install -g svarness` and use
`svarness` in place of `npx svarness@latest` below.

## Search the offline docs

Use [`svarness docs`](../packages/app/src/args.ts) to list the guides
shipped with your version. Search by task, then copy a result's
`page#heading` after `--page`. Omit the heading to read the whole
page.

```sh
svarness docs "voice input"
svarness docs --page official-extensions#talk-voice-input-and-dictation
svarness docs --page talk
```

These commands don't start a chat or call a model. In live chat, ask
in your own words. The model can search the same guides with
[`svarness_docs`](../packages/model/src/tools/docs.ts).

## Try the offline demo

```sh
npx svarness@latest --demo
```

Your package manager may need to download svarness. The
[tour](../packages/app/src/demo/index.ts) itself needs no network,
account or API key. A scripted model works on real files in a
temporary folder, not your project.

- Type `1` and press Enter. Use `next` to advance or `tour` to list
  the steps.
- To jump straight to an edit, send `fix the greeting`. Click
  `greet.ts` to inspect the diff, then type `/undo` and press Enter.
- Press Ctrl+C twice to quit. Start without `--demo` for live chat.

## Start your first session

Open a terminal in the project you want to work on. If you’d rather
try an edit outside your project, use the
[offline demo](#try-the-offline-demo).

```sh
npx svarness@latest
```

The current directory is the workspace. To use another folder, pass
`--workspace DIR` ([launch options](../packages/app/src/args.ts)).
Type `/` in the input box to browse [commands](commands.md).

### Check trust and approvals

If svarness asks whether to trust the project, the decision covers
project [MCP servers](mcp.md) and
[project extensions](installing-extensions.md#load-an-extension-automatically).
Choose `Do not trust` if you haven't reviewed them. Use `/trust` to
change the [decision](trust.md) later.

F2 → [Trust and permissions](settings.md#trust-and-permissions) sets
project trust and which variables to hide from shell commands. Live
chat sends conversation history and tool results to your provider. By
default, [file edits](file-edits.md) apply at once and
[shell commands](shell.md) run as you, without asking. The workspace
is a starting folder, not a sandbox.

### Choose a provider and model

A live terminal session opens the
[pickers you need](../packages/app/src/commands/provider-commands.ts):

1. Without credentials, `/login` opens. Choose a provider and sign in
   or paste its API key. An environment key skips this step.
2. Without a model, `/model` opens. Pick a model and check its name in
   the header. Run `/model default` to use it in new sessions.

Press Esc to skip setup. You can run either command later. A
[command-line prompt](#command-line-prompts) waits for setup and isn’t
sent if you cancel. See [providers and login](providers.md).

### Make your first edit and run a test

Start with a question. For example:

> Find one small test in this project. Show me what it checks and how
> to run just that test. Don't edit files or run commands yet.

Check the suggested command before continuing. If it fits your
project, send:

> Add one edge case to that test file using `edit_file`. Run just that
> test file. Don't install anything or change production code.

Click the edited file to see the diff. Click the command to check its
output and exit status. Esc stops a running reply; it doesn't roll
back work already done.

### Undo the edit or return later

- `/undo` reverts recorded edits from the latest turn with changes,
  not shell commands or the conversation. Check the result: a file
  changed since the edit is skipped. See
  [undo and rewind](undo-rewind-branch.md).
- To come back later, use `/name` followed by a name, then quit with
  Ctrl+C twice. Start in the same workspace and pick the saved
  [session](sessions.md) from `/history`.

For a longer task, see how to
[investigate a regression using earlier sessions](examples.md#investigate-a-production-regression-using-earlier-sessions)
or
[save a recurring review as a skill](examples.md#turn-a-recurring-code-review-into-a-project-skill).

## Add an optional extension

[Official extensions](official-extensions.md) are separate packages.
Install them in a live session, not the offline tour. For example, to
dictate into the composer, ask in chat:

> Install Talk for this project only so I can dictate messages.

Run `/reload`, check `/extensions`, then run [`/talk setup`](talk.md).
See [Browse extensions](https://svarness.com/extensions) for more
requests and the commands to run yourself.

For a command specific to your project, you can also
[ask svarness to build an extension](custom-extensions.md#ask-svarness-to-build-an-extension).

## Command-line prompts

With a model configured, pass the first message on the command line.
Use `--` before a prompt that starts with a dash. `svarness --help`
lists the [options](../packages/app/src/args.ts); `svarness -v` prints
the installed version.

```sh
svarness "Explain the test setup"         # stay in chat
svarness -p "Which tests cover parsing?"  # print the reply and exit
git diff | svarness -p "Review this diff"
svarness --mode json --no-session < prompt.txt
```

`-p` (`--print`), `--mode text|json` and piped input each run one turn
without the terminal UI. Piped text follows the command-line prompt,
separated by a blank line. With no argument it is the prompt. Text
output is the reply. JSON output is one object with `reply` and, for a
saved chat, `session_id`. Errors go to stderr with a nonzero exit
status. [Print mode](../apps/terminal/src/print.ts) uses live tools:
it can edit files and run commands. It skips naming and next prompt
suggestions. If a trust decision is needed, run interactively or pass
`--approve` or `--no-approve` for this run.

Use `--max-cost USD` to
[set a session cost limit](usage.md#set-a-session-cost-limit), for
example `svarness --max-cost 2.50 -p "Review this branch"`. The last
request can take you over budget.

`--no-session` keeps history, usage and traces in memory until exit.
It does not undo file edits or hide the prompt from the model
provider. For a saved chat, see
[resuming a session](sessions.md#saved-sessions).

## Troubleshooting

- _Node version error:_ run `node --version` in the shell where you
  start svarness. Switch to a supported version before trying again.
- _Model providers unavailable:_ exit the offline demo. If `/model`
  lists no models in a live session,
  [check credentials](providers.md).
- _Wrong files:_ quit and restart with `--workspace` followed by the
  project path. Type `@` to [browse the workspace](mentions.md).
