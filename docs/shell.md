---
title: Shell commands (!, !! and run_command)
description:
  Run a command in the composer, choose whether to share the output
  and check the shell environment and limits.
---

# Shell commands

## From the composer

Start a command with `!` to share the output with the model or `!!` to
keep it local. A space after the prefix is optional. The composer
border changes colour and shows which you've chosen. Press Enter to
run the command without asking the model for a reply.

| Example           | Where the result goes                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| `! pnpm run test` | The command, exit status and output tail are saved in the session and included with your next prompt. |
| `!! git status`   | The terminal shows the command and output. Neither goes into the conversation.                        |

[Composer commands](../packages/app/src/composer/controller.svelte.ts)
run in the workspace, not in an agent's directory. Output opens as it
arrives. Ctrl+O toggles it. Both prefixes run immediately, even while
the model replies. Esc stops the newest foreground composer command
without stopping the reply. `!` adds its result after the current
turn, not to the request in progress. Automatic
[queue delivery](queue.md) waits for foreground commands. Both
prefixes run without a timeout. `!!` keeps the command out of the
conversation, not its effects: files it changes and any temporary
output log are still on disk. `/undo` does not revert shell edits.

## Background tasks

Run `/tasks start pnpm test` to keep chatting while the tests run. The
[command](../packages/app/src/commands/task-command.ts) returns a task
ID. The footer shows the number running in the background. You get a
notice when each finishes. Use `/tasks wake pnpm test` to also ask the
model to follow up in this session. Completion joins the
[steering queue](queue.md#delivery). Cancelling a task does not wake
the model.

Click `/tasks` in the footer or type it, even during a reply. In the
[task panel](../apps/terminal/src/commands/tasks.svelte):

- Use ↑ and ↓ to choose a command. Check its elapsed time, live output
  and exit status. PgUp and PgDn scroll. End follows new output.
- Select a running foreground command from the model, `!` or `!!`.
  Press `b` to move it to the background without restarting it. Press
  `w` instead to also wake the model when it finishes. `!!` stays
  local and has no wake option. `!` still shares its result.
- Press `x` to cancel a background task. Esc closes the panel. Outside
  the panel, Esc does not stop background tasks.

Switching sessions, reloading or exiting stops and clears the
[tasks](../packages/core/src/shell-tasks.svelte.ts).

## From the model

The model can
[start, inspect or cancel background tasks](commands.md#codemode). It
runs foreground commands with
`run_command {command, timeout_seconds?}`. Tool:
[packages/model/src/tools/command.ts](../packages/model/src/tools/command.ts).
Runner: [packages/local/src/shell.ts](../packages/local/src/shell.ts).
Run flow:
[packages/core/src/command-run.ts](../packages/core/src/command-run.ts).

To stop or ask before a model command, add an extension that handles
`tool_call` (see
[custom extensions](custom-extensions.md#ask-before-a-shell-command)).
Commands you type with `!`, `!!` or `/tasks` are not model tool calls
and do not trigger these hooks.

## Running

- `bash -c` (`sh -c` without bash) in the workspace root, in its own
  process group, with no stdin.
- `run_command` has no default timeout. `timeout_seconds` accepts
  positive seconds, including fractions, up to the Node timer limit
  (2,147,483.647 seconds). Cancelling or timing out a local command
  sends SIGKILL to its process group on Unix.
- Shell exit does not kill background jobs. The runner reads output
  until the pipes close or go quiet for 100 ms after exit. Redirect
  both streams so a server can keep writing after the command returns:
  `npm run dev >dev.log 2>&1 &`.
- The local runner combines stdout and stderr. The model gets the exit
  status and a [searchable preview](context-sidecar.md) from the end.
  With the sidecar off, it gets the last 2,000 lines or 50 KiB.
  [Direct calls](../packages/rules/src/command-text.ts) strip colour
  codes and carriage returns. In [Codemode](commands.md#codemode),
  `tools.shell.run` returns the runner's retained `output` without a
  status header. Inspect `exit_code` and `timed_out` even when the
  call resolves: nonzero exits return data. Check `truncated` and
  `omitted` before treating output as complete. A blocked call or
  runner failure without a process result rejects.
- Beyond 2,000 lines or 50 KiB, the local runner writes the full
  output to a private temporary log and reports the path or a save
  error. The [runner](../packages/local/src/shell.ts) retains at most
  the last 1,048,576 UTF-16 code units in memory. Use the log for
  earlier output.
- Each command updates in place as it finishes. Click its row to show
  the full command and output. Failed commands open automatically.
  Click the row or the output to close it. Drag to select text without
  closing it. The [composer](../packages/app/src/status.ts) shows
  `Running command…` and elapsed time.
- Ctrl+O toggles the running command or the newest output. The
  [terminal](../packages/ui/src/activity-row.svelte) shows the last
  Inline diff lines.
  [Saved commands](../packages/history/src/transcript.ts) keep the
  last 16,384 UTF-16 code units.
- Output that is one source file is coloured by the file's language:
  `cat`, `head` or `tail` of one file (options `-n`, `-b`, `-s` for
  `cat`; a line count for `head` and `tail`) and `sed -n 'N,Mp' file`,
  with a known extension, a zero exit and fewer than 16,384 UTF-16
  code units of output. A `cat -n` line-number gutter is kept muted
  and is not coloured. A pipe, a redirect, a glob, a variable, several
  files or any other command skips source highlighting
  (`packages/presentation/src/commands/source.ts`).
- Other command output displays ANSI colours and styles, including
  colours set on earlier lines hidden by the fold
  (`packages/presentation/src/ansi-spans.ts`).
- Telemetry (`command_runs`) keeps the command, status, exit code and
  timing, never output.

## Environment

Local commands inherit the environment, including credentials. To omit
variables, set [Hidden env vars](settings.md) in F2. Enter names or
patterns separated by commas, for example `*_TOKEN, EXAMPLE_API_KEY`.
Matching ignores case and `*` matches any sequence. The
[setting](../packages/app/src/settings/settings.svelte.ts) ignores
entries starting with `!`.

## Limits

- Nothing checks what a command does. It can read any file your user
  can and write anywhere. Hiding variables stops `env` from printing
  keys; it does not stop a command from reading a credential file.
- Commands run as you, with your network access.
