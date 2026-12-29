---
title: Official extensions you can install
description:
  Choose and install extensions for Git, SQLite, voice calls, desktop
  control, Rex terminals, dictation, agents, shared rooms, questions,
  language servers, MCP, sandboxes or replays.
---

# Official extensions you can install

The svarness team maintains these extensions. Install one by copying a
request into a live chat or by running the
[install command](installing-extensions.md) in a shell. The offline
demo doesn't load extensions.

By default, packages load in every workspace. Add “for this project
only” to a request to install in a [trusted project](trust.md)
instead. After installation, run `/reload` and check `/extensions` for
errors.

## Agents: run background agents

Install [Agents](agents.md): `@svarness/agents`.

> Install Agents so two reviewers can message each other directly.

Ask for a second reviewer, then open `/agents` to follow its work.

## Collaboration: join a shared room

Install [Collaboration](agents.md#rooms): `@svarness/collaboration`
and `@svarness/agents`.

> Install Collaboration and Agents so I can join a shared room.

Open `/room review` and use `/room invite` to bring agents and live
sessions together.

## Talk: voice input and dictation

Install [Talk](talk.md): `@svarness/talk`.

> Install Talk so I can dictate messages.

Run `/talk setup` to choose dictation for an editable draft or native
audio to send a voice note. Hold Space to record.

## Live: talk and share your screen

Install [Live](live.md): `@svarness/live`.

> Install Live so I can talk to an agent while sharing my screen.

Run `/live setup` to save your OpenAI API key, then `/live` to open
the call page.

## Desktop: share screenshots and control

Install [Desktop](desktop.md): `@svarness/desktop`.

> Install Desktop so an agent can inspect my screen.

Run `/desktop view` for screenshots or `/desktop start` to allow mouse
and keyboard input too.

## Rex: run commands in persistent terminals

Install [Rex](rex.md): `@svarness/rex`.

> Install Rex so I can run tests in a terminal pane and get the
> result.

With the local Rex server running, ask the agent to list your Rex
sessions or start a command in a new pane.

## Ask User: choose from a list in chat

Install [Ask User](ask-user.md): `@svarness/ask-user-tool`.

> Install Ask User so the model can offer me choices in chat.

Ask for two ways to solve a problem and pick one from a list.

## Git: stage files and commit

Install [Git](git.md): `@svarness/git`.

> Install Git so I can review my working tree and commit selected
> files.

Run `/git` to compare staged and unstaged changes. Press Space on a
file to stage it.

## SQLite Explorer: browse tables and run SQL

Install [SQLite Explorer](sqlite-explorer.md):
`@svarness/sqlite-explorer`.

> Install SQLite Explorer so I can inspect tables and run SQL queries.

Run `/sqlite` and choose a database. Click a table to see its fields
without running the suggested query.

## Language servers: find definitions and check for errors

Install [Language servers](lsp.md): `@svarness/lsp`.

> Install LSP so I can find definitions and check edits for errors.

Set up a language server for your language, then ask where a symbol is
used.

## MCP: connect tools from a server

Install [MCP](mcp.md): `@svarness/mcp`.

> Install MCP so my agent can use tools from my servers.

Configure a server in `mcp.json` and check its status with `/mcp`.

## Sandboxes: run agents remotely

Install [Sandboxes](sandboxes.md): `@svarness/sandbox` and
`@svarness/agents`.

> Install Sandboxes and Agents so agents can work remotely.

Check Docker Cloud or Daytona with `/sandbox`.

## Workflows: replay tasks and compare models

Install [Workflows](workflows.md): `@svarness/workflows`.

> Install Workflows so I can replay tasks and compare models.

Run `/eval help` to see how to save a task.
