# @svarness/agents

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/agents?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/agents)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run agents in the background while you keep working in svarness.
Agents can exchange messages, work in separate Git worktrees and
report back to the conversation that started them. Each agent can
manage its own workers. The
[scheduler](https://github.com/svarness/svarness/blob/main/extensions/agents/src/scheduler.ts)
shares execution slots across all levels, including when a lead waits
for a worker to report back.

## Install

```sh
svarness install npm:@svarness/agents
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Preferences

In F2, open _Agents_ or search for a
[setting](https://github.com/svarness/svarness/blob/main/extensions/agents/src/preferences.ts).

- _Agents at once_ lets 1, 2, 4 (default) or 8 agents run across the
  team. Other agents wait in the queue.
- _Finished branch_ defaults to _Pull request, else ask_. If opening a
  pull request fails, choose whether to merge into the current branch.
  _Keep the branch_ skips both publishing and asking.

The pull request title uses the agent's first commit subject. If only
an automatic worktree or sandbox commit comes back, the title uses the
first line of the task with known secrets masked, and the body lists
the changed files. Keep private details out of the first line.

## Agents and messaging

The [entry point](src/extension.ts) registers `/agents`, `/agent-tree`
and a tool source. The [team](src/team.ts) uses `api.conversations()`
to create children, schedules turns, routes [mail](src/mailbox.ts) and
handles worktree and sandbox results. It looks for a workspace manager
under `api.provided('workspace')`.

[Messaging](src/messaging.ts) connects the
[peer inbox](src/peer/inbox.ts) to `api.inbox()` and
[local Unix sockets](src/peer/sockets.ts). It validates incoming mail,
keeps pending letters with their original session and supplies
`agents.messaging` for Collaboration.

For a direct message from an untitled session, the inbox shows a short
session ID. Delivery and private replies use the full ID.

An extension can provide a synchronous formatter with
`api.provide('agents.peer-format', format)`. For an incoming session
letter, return `undefined` or a record with `sender` (display name),
`text` and `reply` (one line of reply instructions). Check the letter
against local state before supplying a route. The first matching
formatter wins. The [inbox](src/peer/inbox.ts) keeps the sender and
recipient IDs and skips formatters for delegated agent mail.

The [messaging provider](src/messaging.ts) also accepts
`agents.child-tools` factories. A factory receives a function that
returns the live child's session ID, not the parent's. Each local
child with extension tools gets its own bindings. The provider's
`request` method queues a separate turn for that ID. Its reply
callback receives that turn’s final text and optional ordered Markdown
and generated view parts. [Private team messages](src/requests.ts)
wait until the routed turn finishes.

Run `/agents` to open the picker or `/agents name` to open a direct
agent.

Run `/agent-tree` to follow the
[live team](https://github.com/svarness/svarness/blob/main/extensions/agents/src/delegation-feed.ts).
Each row shows status and a path such as `api › reviewer`. Press Enter
or click a row to see its task and spawn call when available. Esc goes
back. Reading the tree does not consume mail or start a model turn.
The tree shows the current team, not saved history or usage totals.

## Share a delegated turn’s activity

When a task supplies an opaque `activity_ref`, the coordinator can
pass it to `agent_spawn`. The
[scheduler](https://github.com/svarness/svarness/blob/main/extensions/agents/src/scheduler.ts)
tracks only that first turn. The local `agents:activity` event carries
`ref`, a unique `run` ID and `state`: `started`, then `finished`,
`failed` or `stopped`. No agent name or message is included. A
finished turn does not verify a task. Queued work that never runs,
follow-ups and nested workers emit nothing. Switching sessions or
unloading ends reporting.

## Delegate a direct message

Ask “Have greeter say hi here and directly to session A.” The
coordinator uses the full destination ID from `session_list` as
`session_send_to` on
[`agent_spawn`](https://github.com/svarness/svarness/blob/main/extensions/agents/src/tools.ts).
The agent calls `session_send` with just `text`. The destination is
fixed; the agent gets neither session discovery nor inbox access. Its
workers do not inherit the destination. Without it, the agent reports
to its parent as usual.

Both sessions need the updated Agents extension. The message keeps the
owning session in `from` and names the sender in `agent`. Older strict
readers reject these messages. Replies to `from.id` reach the owner. A
receipt means acceptance, not an answer. If the recipient is offline,
the send fails. The agent’s final reply still goes to its parent.

See
[Agents](https://github.com/svarness/svarness/blob/main/docs/agents.md)
for workspaces and messaging.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
