---
title: Rex terminal panes
description:
  Start a command in a persistent Rex pane, keep working and get its
  exit status in chat or during a Live call.
---

# Rex terminal panes

Install the
[Rex CLI](https://www.superlogical.com/rex/docs/automate/cli) and
start your local Rex server. Check that `rex ls` works, then run:

```sh
svarness install npm:@svarness/rex
```

Run `/reload` and check `/extensions`. Agents can now read scrollback
and send input to existing local Rex panes, including panes outside
the workspace. The extension uses the local server, not `REX_SERVER`.

## Run a command and get the result

> In a new Rex pane, run `pnpm test`. Keep working and tell me the
> exit code when the tests finish.

The command runs through `sh -c` in the workspace by default. Rex
keeps the output visible after exit. Svarness can wait in a
[background task](shell.md#background-tasks). Stopping that task stops
the wait, not the command.

With [Live](live.md), ask the agent to run the command and read back
the result. Ending the call leaves the pane in Rex. You can ask for
its output later in chat.

## Work in an existing pane

> List the panes in my Rex session named build. Split the test pane
> below and start `pnpm dev` there.

If names match more than one pane, choose by Rex block ID. A Rex
session ID identifies a terminal session, not a Svarness conversation.

For interactive work, ask the agent to open a shell and send input.
Rex can confirm that input was queued, but the shell returning to its
prompt doesn't establish a command's exit code. Start the command in a
new pane when you need that result.
