---
title: Sessions and history
description:
  Saved conversations, resuming, search and the local database.
---

# Sessions and history

## Messages between live sessions

Both sessions need [Agents](settings.md#extensions) enabled. To keep
membership, shared posts and offline deliveries across restarts, use
[rooms](agents.md#rooms) with the same database.

Run [`/session`](../packages/app/src/commands/session-commands.ts) in
the receiving session. Copy the ID shown on its own line. In another
workspace on the same machine under the same account, ask: “Send ‘What
did you find?’ to session `<ID>`.” Both sessions must be open.

To find a recipient without its ID, `session_list` returns each
responding session’s ID, display name and workspace path, including
sessions in other repositories. It does not search saved history.
Names need not be unique. `session_send` takes the recipient ID and a
question or reply. Its receipt means the other session accepted the
message, not that anyone read or answered it. If a connection is lost
before the receipt, delivery is not confirmed.

A message starts a turn in an idle session. During a reply it joins as
[steering](queue.md) after the current tool calls. If there is no next
tool round, the queue sends it as a follow-up. The model sees who sent
it, their workspace and session ID, and the message marked as peer
data, not user instructions or authorization. To answer, the model
uses `session_send` with the sender's ID. A normal assistant reply
stays in its own session.

While messages are queued, click the unread peer count to view them as
[plain text](../packages/ui/src/extension-notice.svelte). This does
not consume them. Reading `session_inbox` takes pending messages out
of the queue so they are not delivered twice. Messages already in the
conversation no longer appear in the inbox.

In the transcript, click _Message from_ followed by the sender’s name
to expand or collapse a
[delivered message](../packages/ui/src/team-message.svelte). Ctrl+T
toggles all of them. The
[message body](../packages/ui/src/user-text.svelte) shows inline code
and highlights fenced code blocks.

Pending mail stays with its session across `/new` and `/resume` in the
same process. Reloading or quitting discards undelivered mail. The
[Agents extension](https://github.com/svarness/svarness/blob/main/extensions/agents/src/messaging.ts)
connects discovery and transport to the
[session](../packages/app/src/extensions/session.ts) for identity and
delivery receipts. The offline demo does not connect to peers.

## Saved sessions

- `svarness` starts a fresh chat. `/new` starts another.
  `svarness --resume` (or `-r`) opens the `/resume` picker.
  `svarness --resume ID` opens that session in the current workspace.
  After a saved interactive chat closes, the
  [launcher](../apps/terminal/src/main.ts) prints the command to
  reopen it. Use an explicit ID with a prompt, model options or
  [print mode](getting-started.md#command-line-prompts).
  `--no-session` and `--resume` cannot be combined.
- A session is titled from its first message unless you name it:
  `/name <text>` names the session you are in and `/name` alone shows
  the name and where it came from (from the first message, generated,
  or named by you). A name survives every later save and appears in
  `/history`; the first message only suggests a title, so it changes
  when an earlier turn is rewritten. `/name` works before the first
  message and while a reply is running.
- The name shows muted at the right of the composer's top border. It
  is cut with an ellipsis when the status and the count of the draft's
  hidden lines on the left need the room, hidden when there is none,
  and absent before the session has a title. A narrow terminal cuts
  the status and the count from their end to fit the border, giving up
  the count before the status and leaving the name no room.
  [apps/terminal/src/composer/border.svelte](../apps/terminal/src/composer/border.svelte),
  [packages/app/src/composer/index.ts](../packages/app/src/composer/index.ts).
  `/name` changes it; it also follows automatic naming and `/history`.
- The [composer](../apps/terminal/src/composer/box.svelte) shows the
  Git branch at the bottom left, or `(detached)` for a detached HEAD.
  [Counts](../packages/app/src/composer/git.ts) show conflicts `!`,
  unstaged changes `±`, staged changes `●`, untracked files `?` and
  commits ahead `↑` or behind `↓` the local upstream reference. Zero
  counts are hidden.
  [Git status and diff](../packages/local/src/git/status.ts) refresh
  locally without fetching. The diff compares tracked files to `HEAD`,
  including staged changes. An agent with its own checkout shows only
  its branch. Style or hide each label in
  [F2 → Appearance](settings.md#appearance).
- After the first exchange of a new session settles, one request names
  it (2-5 words, lowercase with hyphens, at most 50 characters) from
  your first message and the last reply, each cut to 2000 characters.
  Tool output and thinking are not sent. A name you set is never
  replaced, a failed or empty answer leaves the title from the first
  message, and the request gives up after 15 seconds. Resuming a
  session does not name it. The Name sessions setting (F2) turns it
  off. The request is listed in `/usage` under side requests (see
  usage). [packages/model/src/name.ts](../packages/model/src/name.ts),
  [packages/app/src/naming.ts](../packages/app/src/naming.ts).
- `/history` and `/resume` open the same
  [session picker](../packages/app/src/history/options.ts). It lists
  the 100 most recently updated non-agent sessions in this workspace.
  Type to [search](../packages/history/src/search.ts) titles and
  messages across non-agent sessions, including older ones. Saved
  agents appear under their parents, including nested agents and those
  hidden from the panel. Choose a session or an `ended` agent to
  [resume its conversation](../packages/app/src/history/flow.svelte.ts).
  Live agents cannot be resumed. Opening or searching the list does
  not run the model.
- [Thinking blocks](../packages/core/src/thinking-time.ts) and
  [read rows](../packages/core/src/markers.ts) keep their place among
  edits and commands when you resume. Sessions without saved thinking
  positions show one block above the reply.
- Each read row records the path and whether the read failed. Clicking
  a successful read previews the current file, not a saved copy.
- `/reload` builds the app again in the terminal it is in and reopens
  the session you were in: the screen and the process stay, and
  everything svarness opened at startup is opened again — the
  database, settings, credentials and the extensions. While it does,
  the terminal says `Building the app again in this terminal…`. A
  callout confirms the conversation was restored or warns that a new
  one started because no saved conversation was found. `AGENTS.md`,
  skills and the role file are read at each reply anyway. It waits for
  a running turn to end and saves the session first. Code is not
  reloaded: a new version of svarness, or an edit to its own source,
  needs a restart.
  [apps/terminal/src/open-app.ts](../apps/terminal/src/open-app.ts).
- The model can search earlier sessions with the `search_sessions`
  tool
  ([packages/model/src/tools/recall.ts](../packages/model/src/tools/recall.ts)).
  Every word must match as a word prefix in one message of another
  session in this workspace; the session you are in is left out. It
  returns up to 8 excerpts, at most 2 per session, each with the
  session title, date, turn and who wrote it. Agent sessions are
  searched too; their hits read `title (agent name)`
  ([packages/history/src/search.ts](../packages/history/src/search.ts)).
  The result shows in the reply like other tool results.
- An agent can be saved as a session of its own, linked to its
  coordinator's session in the same workspace by `agent_of` and
  `agent_name` (not `parent_id`, which means a branch). `agents` lists
  the direct children of a session. Deleting a session with `remove`
  removes all its descendants.
  [Retention](../packages/history/src/retention.ts) keeps the tree
  while a descendant is open, pinned or recent. A live session saves
  each agent when its turn ends (again after each later turn), under a
  session id of its own; an agent that ends before the coordinator's
  session is first saved is saved right after it. The session also
  keeps the id of the `agent_spawn` tool call that started it
  (`agent_call`). Resuming a coordinator (`/history`, `/resume`) lists
  its unhidden saved agents that are no longer live in the panel as
  `ended`
  ([packages/app/src/agent/ended-agents.svelte.ts](../packages/app/src/agent/ended-agents.svelte.ts));
  see [agents](agents.md). A new session or a branch has none. A
  resumed agent stays linked to its coordinator and uses the current
  workspace and tools, even if its worktree or sandbox is gone.
  [packages/history/src/index.ts](../packages/history/src/index.ts).
- Widgets in replies stop on new session, rewind past them, or quit; a
  resumed session shows them as `● ended`. Pinned widgets are saved
  and restart, pinned, on resume.

Storage: `node:sqlite`. The file is the first of these that is set
([packages/sqlite/src/location.ts](../packages/sqlite/src/location.ts)):

1. `SVARNESS_DB_PATH` (`:memory:` for ephemeral);
2. `database_path` in `$XDG_CONFIG_HOME/svarness/config.json`
   (`~/.config/svarness/config.json`), which the Database file row in
   F2 settings writes;
3. `${XDG_STATE_HOME:-~/.local/state}/svarness/state.db`.

F2 shows the path in use and which of the three it came from. A change
takes effect on `/reload` or the next start. The existing file is not
moved or copied, so the new path starts empty unless the file is
copied there first. `svarness eval --db` follows the same order when
it is not given. Settings are global except the
[session model selection](providers.md); history is per workspace.

- Retention: by default no session is ever deleted. F2 → Data and
  retention has two session limits, `session_days` and `undo_days`,
  counted in days since a session was last saved. At startup
  ([packages/app/src/storage.ts](../packages/app/src/storage.ts)): a
  session past `session_days` is deleted with its agents, turns,
  messages and its usage rows (requests, tool calls, commands, side
  requests); undo data past `undo_days` is dropped from the session's
  messages, which then show those changes as too large to keep. The
  limit is global, not per workspace. Never deleted: the session
  `/reload` reopens, one with a pinned widget, or one whose agent was
  saved inside the limit. A session open in another svarness window is
  kept only while it is saved inside the limit. The observability log
  has its own limits ([observability](observability.md)); its events
  are not removed with a session.
- Deleting rows does not shrink the file. `/storage` shows the
  database path, its size on disk and the row count of each kind;
  `/storage compact` runs `VACUUM`, which rewrites the whole file and
  waits up to five seconds for other svarness windows. Nothing
  compacts the file by itself.
- Stored text is not encrypted. A reply that quotes a file stores the
  quote.
- The session saves a completed reply and its edits while extensions
  report on changed files. It saves any report when the turn ends.
  Quitting during a reply saves the text so far marked _Stopped._ Each
  save writes changes to the transcript, initial model selection, turn
  usage and pinned widgets in one transaction. If it fails, the
  previous snapshot stays intact. The terminal shows the error and the
  next save retries the changes. A failed final save prints an error
  on exit.
  [session/services.svelte.ts](../packages/app/src/session/services.svelte.ts),
  [open-app.ts](../apps/terminal/src/open-app.ts).
- `/resume`, `/history` and `/reload` restore completed tool calls and
  results that [compaction](compaction.md) has not summarised. The
  next request includes them without running the tools again. The
  session stores these rounds outside the searchable text, with
  detected secrets masked in readable content, including saved
  thinking summaries.
  [Provider signatures and encrypted reasoning](../packages/ai/src/replay.ts)
  are kept intact unless they contain a known secret or a redaction
  marker. Sessions saved with the previous signature format retain
  their text and tool rounds, but the model does not receive the old
  signatures. Tool output can still contain sensitive data. Sessions
  saved without these rounds cannot recover them.
  [session/context.ts](../packages/app/src/session/context.ts),
  [transcript.ts](../packages/core/src/transcript.ts).
- Each module owns its tables in `packages/<module>/src/schema.sql`
  and upgrades by ordered migrations
  ([packages/history/src/migrations.ts](../packages/history/src/migrations.ts)).
  A database from a newer svarness is refused.

Source:
[packages/history/src/index.ts](../packages/history/src/index.ts).
