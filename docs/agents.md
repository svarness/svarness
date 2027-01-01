---
title: Agents and Collaboration
description:
  Delegate tasks, follow background work, message teammates and make a
  shared plan across sessions.
---

# Agents

[Install Agents](official-extensions.md#agents-run-background-agents),
run `/reload` and ask in a live chat:

> Have a reviewer check the API diff for breaking changes without
> editing files. Report back while I work on tests.

Each agent gets its task, not your conversation. Give it the relevant
paths and decisions. Use [rooms](#rooms) for shared discussions or
[save a team as a skill](software-factories.md) to reuse it.

## The agents panel

Open `/agents` for status, current work and branches, or
`/agents reviewer` to open that conversation directly. If several
saved agents match and none is live, choose one by its session ID in
the
[agents panel](https://github.com/svarness/svarness/blob/main/extensions/agents/src/agent-ui.ts).

### Keys

- ↑ / ↓ select an agent. Enter opens it. Esc goes back.
- `x` stops the selected agent and its workers.
- `h` hides an ended agent without deleting its
  [history](sessions.md#resume-an-agent).

### An agent's view

Check the name on the composer border. Enter sends your message to
that agent while the coordinator keeps working. Choose `/agents` →
_Back to parent session_ to return.

### Follow a team

Open `/agent-tree` to inspect a lead's workers, their assignments and
latest updates. Worker results go to their immediate lead.

## Tools for the coordinator

- `agent_spawn`: start a task with `name` and `task`. The result
  identifies the workspace. Optional arguments let you
  [choose tools and a model](#choose-a-model-and-workspace),
  [delegate a message](#delegate-a-direct-message) or
  [share activity](#share-a-private-workers-activity).
- `agent_send`: send `message` using `to` or `reply_to`. It steers a
  running agent after its current tool call or starts a new turn.
- `agent_read`: read a full message and delivery outcomes by `id`.
- `agent_wait`: wait for mail from `names` (default all). The
  [result](https://github.com/svarness/svarness/blob/main/extensions/agents/src/tools.ts)
  includes agent status and either mail or `No team message` when work
  finishes or the wait times out. `timeout_seconds` defaults to 300
  (maximum 3,600). Returned messages aren't delivered again.
- `agent_stop`: stop an agent by `name` or remove it from the queue.

### Choose a model and workspace

Agents inherit their parent's model, thinking level and available
tools. Override `model` with a
[model ID](providers.md#choose-a-model-and-save-a-default), `thinking`
with a [level](thinking.md) or `tools` with a selection of `write`,
`shell`, `views`, `recall` and `extensions` beyond reading.

Choose `workspace` when starting the agent:

- `here` (default): share the parent's files, including uncommitted
  edits.
- `worktree`: start from the last commit on a separate Git branch.
- A ready [sandbox provider](#sandboxes) such as `daytona`: work
  remotely.

Worktrees and sandboxes retain team tools but omit inherited extension
tools.

### Delegate a direct message

Pass the destination's full
[live session](sessions.md#messages-between-live-sessions) ID from
`session_list` as `session_send_to` on `agent_spawn`. The agent can
then call `session_send` with just `text`. Its final result still goes
to the parent.

## Tools for agents

`post` sends `text` as a quiet `status`, `message` or `question`.
Messages and questions go to the parent by default. Use `to` for a
sibling or `all`, or `reply_to` for the original sender. The final
reply goes to the parent automatically.

### Delegate part of a task

A lead can use `agent_spawn` for its own workers. Names are local to
each team. If message IDs overlap, use `agent_read` with
`scope: "parent"` or `scope: "workers"`.

F2 → _Agents at once_ controls concurrent work across all levels.
Extra agents queue. Each active agent makes its own model requests.

## Team message delivery

Team mail starts a turn when idle or joins the [queue](queue.md).
Previews show up to 1,500 characters. Use `agent_read` for the full
message. `unconfirmed` means no delivery receipt arrived.

## Landing a branch

Choose F2 → _Finished branch_ → _Keep the branch_ before the agent
finishes to skip both publication and the merge prompt.

By default, Agents pushes the worktree or sandbox branch and opens a
PR. The
[merge prompt](https://github.com/svarness/svarness/blob/main/extensions/agents/src/branch/desk.ts)
appears only if publishing fails. The branch may already be on the
remote.

An automatic commit can use the first task line as the PR title.
Missing [Git identity](../packages/local/src/git/identity.ts) fields
default to `svarness` for the author and `svarness@localhost` for
email.

## Sandboxes

A [sandbox](sandboxes.md) receives the repository including
uncommitted changes. Stop the agent to bring changes back on a branch.
If recovery fails, use [`/sandbox clean`](sandboxes.md#clean-up). A
retained sandbox can [cost money](sandboxes.md#cost).

## Sessions and usage

[Resume an ended agent](sessions.md#resume-an-agent) from `/history`.
The coordinator’s [session usage](usage.md) includes all saved agents
and their workers. Resume a lead and run `/usage` to see its team
alone.

## Rooms

[Install Collaboration and Agents](official-extensions.md#collaboration-join-a-shared-room)
in sessions using the same SQLite database and configuration folder.
Run `/reload`, then try these commands, returning to chat with Esc:

```text
/room release
/room invite api
/room @api Has the public signature changed?
/room @all Keep the existing signature.
```

Inviting someone shares room history. Listening is on by default and
can start paid turns even for members you didn't address. Use
`/room listen off` to disable it for the room.

### Workspace

Open `/room` or `/room list` and select a room. Use `/room rename` to
enter a new name for the selected room. Tab moves between panes, Enter
selects or sends, Shift+Enter inserts a line and Esc goes back.

- In the room, Enter notifies the coordinator unless you address a
  member.
- Selecting a member filters shared posts. Replies there are public to
  the room.
- Choose _Direct messages_ for private delivery. Ordinary chat prompts
  stay in your own session.

### Follow a thread

`/room history` opens the room workspace with threads and delivery
receipts. `/room reply` notifies the author. `/room post Build passed`
shares a quiet update. Agents use `room_reply` for shared replies and
`session_send` for private ones.

### Invite a working agent

Start a local agent, then use `/room invite` and pick it by name.
Address it with `@name` or `@all`. Its answer appears in the thread.
Workers need their own invitations.

### Let teammates read along

Set `/room responsibility @client Maintains the SDK` so the client
reviewer can flag relevant API changes without a mention. Listening
uses shared room context, not private chats. `/room listen off` drops
pending checks, not turns already running. `/room listen on` resumes.

### Share generated views

Select the room, return to chat and use `/room share`. A shared view
includes all of its JSON view data, even fields it doesn't display.
The script and surrounding chat stay private.

### Shared plan

Open `/room plan` to inspect tasks and dependencies. For example:

```text
/room plan goal Ship the API
/room plan question Which response format?
/room plan task Write the client guide
/room plan decide
```

Assign owners and select the question as a dependency of the task. Use
`/room plan decide` to record or change the answer. _Review_ flags
affected work. `/room plan revise` lets you review or reassign it.

### Coordinate room tasks in Codemode

> Create a release room. Ask backend to check the API and frontend to
> review the client against that decision. Collect both reports.

Call `room_plan` to see current versions and dependencies. All
`room_*` tools are available only through
[Codemode](commands.md#find-and-call-tools-in-codemode). Use
`room_create`, `room_invite` and `room_assign` to set up the team,
`room_update` for decisions and `room_history` for threads.

### Share a private worker's activity

Read `room_plan` with `room` and `item`. Pass its `activity_ref` to
`agent_spawn` to share the first turn's start and outcome without the
worker's name, messages or result. Read the item again after a task
revision, session switch or reload.

### Report evidence

Owners submit `room_report` with the task ID and version. A verified
report includes `evidence` and can list `files` and `checks`. It
records what the owner checked; it doesn't run tests.

### Return to a room

Resume the original session with `/resume`. A new agent with the same
name has a different ID. `/room leave` deselects the room without
ending membership. `/room remove @name` removes a member and pending
mail. `/room delete` deletes the selected room and its shared history
for everyone.

In a post's delivery details, `pending` awaits dispatch, `claimed` is
in progress, `queued` means accepted and `delivered` confirms
delivery, not a reply. If the claiming process exits, the recipient
can
[retry delivery](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/posts.ts)
on reconnect. Reloading doesn't release a live process's claim.

Back up the whole `collaboration/` configuration directory with the
session database. Keep `destination.db` with it: it stores your
[local identity](../extensions/collaboration/src/handoff.ts).
