---
title: Slash commands
description: Slash commands, available tools and Codemode scripts.
---

# Slash commands

Type `/` in the composer to open the command list. The rows unfold
unless [Reduce motion](settings.md) is on. Typing filters immediately.
Tab completes without running; Enter runs. The table lists the
[core commands](../packages/app/src/commands/commands.ts).
[Extensions](settings.md#extensions) register additional commands at
startup, including [`/git`](git.md) and
[`/sqlite`](sqlite-explorer.md) when installed. Run `/reload` to apply
changes. For scripts that call tools, see [Codemode](#codemode).

While a reply runs, these commands wait until it ends and are then run
in order, as queued messages are: `/history`, `/resume`, `/new`,
`/fork`, `/reload`, `/undo`, `/rewind`, `/compact`, `/login`,
`/logout` and `/skill:name`.
[Custom commands](extension-ui.md#add-a-command-and-an-f2-setting) can
also wait by setting `changes: true`. The picker marks waiting
commands "after the reply". The rest run at once.

## Core slash commands

| Command          | Does                                                                                      | Page               |
| ---------------- | ----------------------------------------------------------------------------------------- | ------------------ |
| `/help`          | Browse commands                                                                           | this page          |
| `/settings`      | Open settings (F2)                                                                        | settings           |
| `/theme`         | Choose a color theme (F6)                                                                 | settings           |
| `/suggest`       | Next-prompt suggestion: on, off, or empty to show it                                      | settings           |
| `/tools`         | Show workspace tools and limits                                                           | this page          |
| `/tasks`         | Inspect, background or cancel shell commands; `start` or `wake` runs a new task           | shell              |
| `/history`       | Resume a saved session in this workspace                                                  | sessions           |
| `/resume`        | Same as `/history`                                                                        | sessions           |
| `/new`           | Start a fresh workspace session                                                           | sessions           |
| `/fork`          | Switch to a copy of this conversation; add a name with `/fork alternative-design`         | undo-rewind-branch |
| `/session`       | Show this session’s ID, name and workspace                                                | sessions           |
| `/name`          | Name this session; empty shows the current name                                           | sessions           |
| `/reload`        | Reopen this session in place, applying extension edits and pending switches               | sessions           |
| `/undo`          | Revert the latest turn with applied edits (Ctrl+Z)                                        | undo-rewind-branch |
| `/rewind`        | Go back to an earlier turn, or branch (Esc Esc)                                           | undo-rewind-branch |
| `/compact`       | Summarise older turns to free context; text is focus                                      | compaction         |
| `/usage`         | Show model and tool usage                                                                 | usage              |
| `/observability` | Open the dashboard in your browser; tui for terminal trace; 24h, 7d, 30d, all for reports | observability      |
| `/storage`       | Show the database file, its size and row counts; `compact` shrinks it                     | sessions           |
| `/skills`        | List reusable workflows, skills and which were loaded                                     | skills             |
| `/skill:name`    | Send the named skill with an optional request; Tab completes the name                     | skills             |
| `/context`       | Show what fills the context, and its AGENTS.md files                                      | skills             |
| `/trust`         | Decide whether this folder may load extensions                                            | trust              |
| `/extensions`    | Show current and pending switches, loaded files and errors                                | settings           |
| `/watch`         | Pin a live widget; Tab lists the sources                                                  | widgets            |
| `/widgets`       | List live widgets                                                                         | widgets            |
| `/unwatch`       | Stop and unpin a widget by id (^X: the newest pin)                                        | widgets            |
| `/pin`           | Move a live widget from a reply to the pinned area                                        | widgets            |
| `/model`         | Choose the session model; `/model default` saves it for new sessions                      | providers          |
| `/login`         | Add an API key or sign in to a provider                                                   | providers          |
| `/logout`        | Remove stored provider credentials                                                        | providers          |

## /tools

`/tools` lists the tools available to the model.
[Local file tools](../packages/local/src/workspace/tools.ts) use your
account's permissions and follow symlinks. `read` accepts a one-based
line `offset` and a `limit` for paging through text. `list` accepts an
entry `limit`. See [file edits](file-edits.md) for writes and
[shell commands](shell.md) for `run_command`.

## Codemode

`codemode` runs JavaScript in QuickJS. Scripts can call the session's
file and shell tools, [context tools](context-sidecar.md) when
enabled, and extension tools exposed to scripts. Filter large logs and
diffs in the script: only its returned or printed text goes into the
conversation, not the text of intermediate calls. A script can change
files and run commands. Calls go through the same
[extension hooks](../packages/model/src/tools/dispatch.ts) as direct
calls. Esc cancels the run. The
[script runtime](../packages/local/src/codemode.ts) allows 256 MiB per
worker, with no default script deadline. Two scripts run at a time,
counting those of [agents](agents.md). Others wait their turn, for up
to 60 seconds. Images returned by the tools a script calls are shown
to the model beside its result.

[Find tools](#find-and-call-tools-in-codemode),
[run background tasks](#run-background-tasks-in-codemode),
[read files in parallel](#read-files-in-parallel-with-gather) or
[share data between scripts](#share-data-between-codemode-scripts).

### Find and call tools in Codemode

To call extension tools in Codemode, use `tools.extensions` by
default. For example, `await tools.extensions.room_plan({})` lists
your rooms with [Collaboration](agents.md#rooms) installed. Extensions
can [choose a different path](extension-api.md#register-a-tool).

File operations use `tools.workspace`, commands use `tools.shell` and
saved results use `tools.context`. Direct model calls still use names
like `list` and `run_command`.

Use `await search_tools(query)` to find a tool, then
`await describe_tool('workspace.read')` to check a path's arguments
and result type. An extension can return structured JSON instead of
text to the script.

### Run background tasks in Codemode

For a [background shell task](shell.md), `tools.shell.start` returns a
task snapshot without holding a worker open. Save its ID to check
output from a later script:

```js
const task = await tools.shell.start({
	command: 'pnpm test',
	wake: true,
});
store('tests', task.id);
return task.id;
```

```js
const task = await tools.shell.status({ id: load('tests') });
return [task.status, task.exit_code, task.output.slice(-500)];
```

Use `await tools.shell.cancel({ id: load('tests') })` to stop it. The
[direct tools](../packages/model/src/tools/task.ts) are `start_task`,
`task_status` and `cancel_task`. If the user moves a foreground
command to the background, `tools.shell.run` returns a task with an
`id` instead of a finished command. A result hook that replaces shell
output gives the script its replacement text instead of a snapshot.

### Read files in parallel with gather

In a workspace script, `tools.workspace.list` returns `entries` and
`truncated`. Each entry has a `name` and a `directory` flag. Direct
listings and read-only view scripts still return text. Use `gather`
for independent calls. Results stay in input order even if one call
fails. For example, this script lists the top-level TypeScript files
it could not read:

```js
const page = await tools.workspace.list({ path: '.' });
const files = page.entries
	.filter((entry) => !entry.directory && entry.name.endsWith('.ts'))
	.map((entry) => ({ path: entry.name }));
const rows = await gather(tools.workspace.read, files);
return {
	truncated: page.truncated,
	unreadable: files.filter((_, index) => !rows[index].ok),
};
```

### Share data between Codemode scripts

Use `store(key, value)` and `load(key)` to share JSON between
successful runs in the same session. The
[session store](../packages/local/src/workspace/codemode-sessions.ts)
lives in memory and is lost when the process exits. Each script gets a
fresh VM, even when the worker thread is reused. See `/usage` for run
times and input and output byte counts.

### Inspect Codemode results

Each completed call has a `codemode` row with its status and duration.
Click the row or press Ctrl+O for the newest output. The row shows
highlighted JavaScript, then the result with JSON highlighting when
applicable. Failed calls open automatically. The script and result are
masked for secrets before being shown and saved. See
[activity-row.svelte](../apps/terminal/src/ui/activity-row.svelte) and
[reply/telemetry.ts](../packages/core/src/reply/telemetry.ts).

## Unknown commands

A command outside the
[session list](../apps/terminal/src/extensions/index.ts) and the
[skill catalogue](skills.md#use-a-skill-by-name) is unknown. `/` alone
is `/help`.
