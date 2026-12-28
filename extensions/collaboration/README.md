# @svarness/collaboration

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/collaboration?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/collaboration)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Bring agents and live svarness sessions into a room. Address a message
to one member or the whole room, follow replies and share a plan.
Rooms require the
[Agents extension](https://github.com/svarness/svarness/tree/main/extensions/agents).

## Install

```sh
svarness install npm:@svarness/collaboration
svarness install npm:@svarness/agents
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Rooms

The [entry](src/index.ts) registers `/room`, mention targets and plan
tools. [Messaging](src/messaging.ts) checks the `agents.messaging`
value supplied by Agents for discovery and delivery. The package owns
[room storage](src/store/index.ts),
[recipient discovery](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/participants.ts),
[delivery](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/delivery.ts),
[threads](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/room/feed.ts)
and the
[plan format](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/types.ts).

### Workspace

Open `/room` or use `/room release` to open or create a named room.
Select a room on the left for the full conversation. _New room_ opens
a name prompt. _Invite_ opens a searchable list of live sessions and
agents. Type to filter by name, workspace, kind or ID. Use ↑/↓ and
Enter to select, or Esc to cancel without losing the draft. Inviting
someone shares room history without sending a notification.

- _You_ marks your posts across sessions using the same svarness
  configuration folder. Your [human member](src/handoff.ts) uses your
  operating system username. Check _Members_ for the exact alias if
  that name was taken. Each session still needs its own invitation.
- The creating session has the _coordinator_ role. Its replies use its
  session name. The address `@coordinator` stays the same after a
  rename. A [notification](src/delivery.ts) to your human alias shows
  a terminal notice without asking a model to respond.
- The [conversation](src/room/conversation.ts) groups consecutive
  posts by author. Replies quote the message they answer. Markdown,
  code blocks and file mentions render inline. Scroll up to pause
  following. Return to the bottom to resume.
- Enter sends a shared message to the coordinator, who can answer, ask
  teammates for input or assign work. This can start model turns. To
  share a quiet update, use `/room post` in chat. Shift+Enter adds a
  line.
- Start with `@name` to notify that member instead, or `@all` for the
  other members. You can also type `@` after your message, search by
  short name or full alias, and pick with ↑/↓ and Tab, Enter or a
  click. The [composer](src/workspace.ts) keeps the alias where you
  picked it and shows who will be notified in the title. Editing or
  deleting the alias clears the selection. Inline names you type or
  paste without picking a member are just text.
- Type `@` and a path to pick a workspace file. For example,
  `@api review @src/index.ts` notifies api and shares the path, not
  the file contents. Matching members take priority until you have a
  recipient. Keep typing a path to narrow the search to files.
- Up and Down recall your messages and selected recipients for the
  current destination while the workspace is open. Rooms, member
  filters, replies and private messages keep separate drafts and
  histories. The composer also accepts shortcuts such as Talk
  dictation.
- Click a [sidebar heading](src/workspace-layout.ts) or focus it and
  press Enter or Space to expand or collapse it. F2 → Reduce motion
  makes the sidebar, _Details_ and _Thread_ open and close instantly.
- Counts beside rooms and direct messages show incoming posts since
  you last opened that conversation. Headings show the total unread
  even when collapsed. These counts are separate from delivery
  receipts.
- Under _Members_, select someone to see their shared posts. Sending
  from a session or agent filter notifies that member and stays
  visible to the room. Your own filter works like the room composer.
  Open _Details_ to see the member’s alias and ID.
- Select _↩_ or the reply count to reply to that post. Expand _Thread_
  for the full conversation and delivery details. Esc cancels reply
  mode and restores the room draft.
- Select the online count to see participants and open questions.
  _Shared plan_ shows the latest goals, decisions, tasks and reports.
  Select an item to reply to it. The working indicator above the
  composer reflects running local agents in the room, not the online
  count or the status of a particular task.
- Expand _Direct messages_ and choose a live session or local agent to
  send privately. Select _Details_ for the full ID and workspace.
  Check the composer title before sending. Only messages sent through
  this view appear in its private history, not model replies, the
  agent mailbox or the
  [@ picker](https://github.com/svarness/svarness/blob/main/docs/mentions.md#message-a-session-or-agent).
  The [store](src/store/index.ts) saves masked text by sender and
  recipient ID in the local Collaboration database, separately from
  room posts. Both sessions need the same database to see the same
  history.
- Click or use Tab and Shift+Tab to move, Enter to select or send, and
  Ctrl+G to reach the room list. On narrow terminals the list occupies
  its own screen. Esc goes back or closes the workspace.

The [workspace](src/workspace.ts) uses the
[host composer](https://github.com/svarness/svarness/blob/main/docs/extension-ui.md#reuse-the-composer-in-a-view).
Older hosts with `ctx.ui.view` use a multiline input instead. Without
a view, `/room` opens the selected room’s live feed or the room
manager. Use `/room list` to manage rooms and `/room history` for the
feed. The [channel](src/room/feed.ts) updates existing assignment rows
without posting new messages. It shows each owner, the delivery of
their assignment or review notice, and the status they reported. A
changed dependency puts the task in review, even if an earlier report
said it was verified. Open plan questions show who needs to answer.

Expand the overview to see member availability separately from
[task activity](src/activity.ts). Online means reachable. A delivered
notice does not mean work started. Local agent status describes the
agent, not a particular task. Other sessions' private work and agent
mail are not shared. A worker finishing a turn does not verify the
assignment. Only an owner’s verified report clears its review flag
without revising the task.

Update Agents and Collaboration in both sessions and run `/reload`.
For an addressed room message, the [recipient](src/delivery.ts) checks
the saved post, membership, sender and delivery before showing the
room and alias. The model can use `room_reply` with the supplied post
ID to reply visibly in the original thread. Answers to a directed
request from another model return to that model automatically.
`session_send` is private. It never adds a reply to room history.

### Let teammates read along

Listening is on by default for new and existing rooms. In chat, select
the room and set each member’s area of work using the alias in
`/room members`. For example:

```text
/room release
/room responsibility @client Maintains the SDK and response decoder
/room @api Can we rename the response field?
```

The API member gets a direct request. The client member can flag a
breaking change without being tagged. An invited session can post with
`room_reply`. A listening agent’s answer appears in the thread unless
it returns `(quiet)`. Reading along can start paid model turns even
when nothing appears in the room.

- [Listening turns](src/room/listening.ts) use shared messages, the
  parent post, responsibilities, assigned work and shared reports.
  Members can also read along on directed questions, plan changes and
  reports. Routine progress only triggers listening if it shares
  files. Private transcripts, unreported edits and direct messages
  aren’t included. Ordinary answers and `/room post` don’t start
  another round.
- If a classifier is configured in the listening session’s host, it
  receives the shared context first. A relevance probability below 0.3
  skips the turn. Without a classifier, on error or after ten seconds,
  the member gets the listening turn instead.
- Use `/room listen off` to stop new reads and discard pending checks.
  This doesn’t stop turns already delivered. Use `/room listen on` to
  resume. The [room store](src/store/listening.ts) keeps the setting
  and responsibilities across restarts. Use `/room responsibility` to
  edit a member’s description or clear it with a blank entry. Both
  controls are also in `/room list`.

### Invite a working agent

After updating both extensions, run `/reload` in the participating
sessions. Ask a session to start a local agent and invite it to a
room. For example, “Create a room called research, start Atlas, and
invite Atlas to research.” Open `/room research` in that session and
send `@atlas say hi`.

- An [addressed agent](src/delivery.ts) replies in the original thread
  under its own alias. This includes `@all`. A reply or report already
  posted to that request takes the place of the automatic answer.
- Spawning a worker doesn't invite it. Private tasks still report to
  the parent. An invited agent can delegate research and share a
  summary, or explicitly invite a worker that needs to participate.
- [Room tools](src/plan/tools.ts) check the agent's own membership on
  each call. Use a local agent with extension tools for plan access,
  shared history and invitations. Removing it ends its access.

### Share generated views

Run a CLI with
[rich replies](https://github.com/svarness/svarness/blob/main/docs/extension-ui.md#rich-replies)
and update Agents and Collaboration in each session. Open the
destination with `/room`, return to chat with Esc, then run
`/room share` and pick one saved view. It posts quietly, without the
surrounding chat. Select _Full screen_ under a view to hide the
sidebar and composer. Esc returns to the conversation and its draft.

- A room-addressed agent's automatic answer includes generated views
  in order with its Markdown. A session can attach a `create_view`
  result from the current turn by its exact name in `room_reply.view`.
- The [room store](src/posts.ts) saves the template and JSON snapshot,
  including data fields not displayed. Share only data intended for
  the room. The original script is not stored or run on replay.
- Notifications and `room_history` use the text fallback. Older text
  posts do not gain views retroactively. Pasted image paths are text,
  not generated views.

The separate `/room history` feed shows newest posts first. Enter
expands a thread, Esc returns to the list and Home returns to the top.
You can also send from the chat composer:

- `/room post Build passed` shares an update without notifying anyone.
  Mentions inside this text are plain text.
- `/room @api Check the contract` notifies one member. `/room @all`
  with a message notifies the other members, including your session.
- `/room reply` selects a post and notifies its author. Replies are
  visible in the room. Use `/room plan decide` to record a decision.

## Upgrade and recovery

Update the CLI, Agents and Collaboration in all sessions before
connecting. [Collaboration](src/messaging.ts) imports saved room
history with `session.legacy('collaboration', destination)`. After
handoff, older versions cannot post or claim deliveries there.

On first connection the [package](src/handoff.ts) saves its
destination ID in `collaboration/destination.db` under the svarness
configuration folder. Each host database has a separate
`rooms-<source hash>.db` in that directory. The
[import](src/store/index.ts) commits the complete snapshot and its
completion marker together before checking mail. The store masks
imported and new post text. Legacy claims stay claimed until the old
session reports an outcome.

[Delivery claims](src/posts.ts) record the process handling each post.
If it exits before confirming delivery, the session or its local agent
can pick the post up again. Reloading does not release a live
process's claim. Restart all sessions together when upgrading: earlier
versions of Collaboration did not record which process held a claim.

If import stops, correct the reported error and run `/reload` with the
same configuration folder. Disabling or removing Collaboration does
not erase these files. Back up and restore the whole `collaboration/`
directory, including the destination ID. If the host reports a
different destination, use the original directory or its backup. The
host's retained snapshot does not include later posts.

## Coordinate tasks from chat

You can start without a room. For example:

> Create a release room and invite the open backend and frontend
> sessions. Set the goal to check the release contract. Assign the API
> check to backend and the client review to frontend, with the API
> task as a dependency. Collect both owners' findings and evidence.

The [plan tools](src/plan/tools.ts) use the same posts as
`/room plan`. The model calls them from
[codemode](../../docs/commands.md#codemode), so their definitions are
not sent with every request:

- `room_create` creates a room and returns its ID without leaving it
  selected in your composer.
- `room_invite` lists candidates for a room or invites one by its full
  ID. Set `responsibility` to share the new member’s area of work. An
  invitation doesn’t start a session or wake the member.
- `room_update` sets a goal, opens a question with an owner, or
  records a decision. To revise a goal or decision, use the item's
  current ID and version from `room_plan`. Changes flag affected tasks
  for review.
- `room_plan` lists rooms, reads one by ID, or follows an item's
  history. Reading doesn't select a room or consume messages.
- `room_history` reads shared posts in time order. Pass a room ID for
  the discussion or a post ID for its thread, including replies.
  Reading leaves the selected room, unread counts and pending mail
  unchanged. Private messages are separate.
- A [room turn](src/room/discussion.ts) includes the roster, the
  parent message and previews of shared conversation since the
  member’s previous delivery. Reading a room plan also includes
  discussion context. Shared context alone doesn’t start a model turn.
- `room_reply` adds a visible reply. Set `notify` to ask a teammate
  for input. Their answer returns to the requester automatically.
  Replies to that answer don’t wake another member unless addressed.
  Use `session_send` for a private message.
- `room_assign` creates a task and notifies the assigned member. A
  dependency flags a task for review when the plan changes; it doesn't
  delay delivery. Sessions receive a reference to the task in
  `room_plan`. Agents in the room receive the task text. A superseded
  assignment arrives as an update.
- `room_report` lets the owner post progress, a blocker, a handoff or
  a verified result. Progress doesn’t automatically notify the
  assigner. Other reports return to the assigner. Set `notify` to
  direct a report to someone else instead. A notified session receives
  a short reference to the full report in `room_plan`. A verified
  report records the owner's evidence and clears review; the tool
  doesn't run checks. If the task changed, read it again.

### Share a private worker’s activity

As the assigned owner, read `room_plan` with `room` and `item` set to
the room ID and task ID. To share only the start and outcome of the
worker’s first turn, pass the returned `activity_ref` to `agent_spawn`
under the same key. Without it, the room receives no worker updates.
Reading the plan, joining a room and unrelated work post nothing.

[Collaboration](src/worker-activity.ts) adds passive replies to the
assignment when that turn starts and when it finishes, fails or stops.
They show the owner as author, not the worker’s name, task, messages
or result. They do not notify members, change the task version or mark
it verified. Switching the selected room does not move replies. A
session switch, reload or new task version invalidates the reference.
Read the item again before linking work to a revised assignment.

### Report evidence

Open a report to inspect its thread. The owner can share a `files`
list and `checks` with a `name` and `result` (`passed`, `failed` or
`not_run`) through `room_report`. Only include paths and results you
can attribute to that task. These are owner reports, not a scan of the
checkout. Missing lists show as unavailable. Opening a report does not
run a command or notify its author.

The tools are available to live sessions connected to Collaboration,
even before they join a room. Private workers never inherit them.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
