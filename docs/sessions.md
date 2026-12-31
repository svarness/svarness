---
title: Sessions and history
description:
  Resume a conversation, search earlier messages, contact another live
  session or find the database that stores your work.
---

# Sessions and history

## Saved sessions

`svarness` starts a fresh chat. To continue a saved chat from the same
workspace, run `svarness --resume` (or `-r`) and choose one, or use
the command printed when you closed the chat:

```sh
svarness --resume ID
```

Include the ID when passing a prompt, `--model`, `--thinking` or
[print options](getting-started.md#command-line-prompts). Use
`--no-session` for a new chat you don't want to save.

## Resume a session with /resume or /history

The [session picker](../packages/store/src/history/search.ts) in
`/resume` or `/history` lists the 100 most recent non-agent sessions
in this workspace. Search titles and messages to find older chats,
then select one to reopen it.

### Resume an agent

Saved agents appear under their parent, including nested agents and
agents hidden from the panel. Choose an `ended` agent to resume its
conversation. It stays linked to its parent and uses the current
workspace and tools, even if its worktree or sandbox is gone.

## Why can't I resume a session?

- Check the workspace and
  [storage folder](#where-settings-and-sessions-are-stored).
  `/session` shows the current session ID and workspace.
- If the agent is still live, open it in
  [the agents panel](agents.md#the-agents-panel).
- A chat started with `--no-session` has no saved transcript.
  [Session retention](#session-retention) can also remove older chats.

## Search earlier sessions

Ask “What did we decide about database backups?” The model can use
[`search_sessions`](../packages/model/src/tools/recall.ts) to find
messages from earlier conversations and agents in this workspace. The
current session is excluded. Each search word must match the start of
a word in the same message. Try fewer words if nothing matches.

Each `search_sessions` call returns up to 8 excerpts with title, date
and turn. Open the conversation with `/history`.

## Name a session

Use `/name Release review` to set a title or `/name` to check where
the title came from. Your choice takes precedence over automatic
naming.

### Automatic session naming

After the first exchange, the
[naming request](../packages/model/src/name.ts) sends up to 2,000
characters each from your first message and the last reply, excluding
tool output and thinking. Turn off **Name sessions** in F2 to skip
this [side request](usage.md).

## Read Git counts in the composer

The [composer](../apps/terminal/src/composer/box.svelte) shows the
branch or `(detached)` at the bottom left. The symbols show conflicts
`!`, unstaged `±`, staged `●`, untracked `?`, commits ahead `↑` and
behind `↓`. Zero counts are hidden.

[Git status](../packages/local/src/git/status.ts) uses local
information without fetching. The diff compares tracked files to
`HEAD`, including staged changes. Change or hide these labels in
[F2 → Appearance](settings.md#appearance).

## Reload extensions and settings

Run `/reload` to apply extension edits and pending settings. It waits
for the current turn, saves the conversation and
[reopens the app](../apps/terminal/src/open-app.ts) in the same
terminal. If the selected database doesn't contain the conversation,
svarness starts a new one. Restart the CLI to pick up a new version of
svarness itself.

## What gets restored

- `/resume`, `/history` and `/reload` restore saved tool calls and
  results without rerunning them. The next request includes them or
  their [compaction summary](compaction.md). Opening a recorded read
  previews the file as it is now.
- [Pinned widgets](widgets.md) restart on resume. Other widgets show
  as ended.
- Quitting during a reply saves the text so far as _Stopped_. If a
  [save fails](../packages/app/src/session/services.svelte.ts), the
  previous snapshot remains intact. Check the error before quitting;
  the next save retries the changes.

## Where settings and sessions are stored

[Settings](../packages/store/src/settings.ts) are stored in plain JSON
at `${XDG_CONFIG_HOME:-~/.config}/svarness/settings.json` and apply
across workspaces. Sessions and activity logs are stored in two
separate SQLite databases:

- `history.db` — durable sessions, turns, messages, search index,
  pins, drafts and team mail (scoped to the workspace).
- `observability.db` — high-churn observability events, usage metrics,
  message deliveries and indexed tool context. Deleting
  `observability.db` loses no settings and no chat history.

Run `/storage` to see the active storage folder, combined size and row
counts. **F2 → Data and retention → Database folder** shows which
setting chose that path.

The [first configured path](../packages/store/src/location.ts) wins:

1. `SVARNESS_DB_PATH` (`:memory:` for temporary storage).
2. `database_path` in
   `${XDG_CONFIG_HOME:-~/.config}/svarness/config.json`, set by the
   **Database folder** field.
3. `${XDG_STATE_HOME:-~/.local/state}/svarness`.

Changing the path takes effect on `/reload` or restart. It doesn't
move existing database files. Stored text isn't encrypted. Replies and
saved tool output can contain sensitive data, including file contents.

## Session retention

By default, sessions are kept indefinitely. In
[F2 → Data and retention](settings.md#data-and-retention), choose
**Keep sessions for** and **Keep undo data for** separately. Both
apply across workspaces, counting from the last save.

At [startup](../packages/app/src/storage.ts), expired sessions are
deleted with their agents, messages and usage. A pinned widget, the
session being reloaded or a recent agent can
[keep the conversation tree](../packages/store/src/history/retention.ts).
Having the chat open in another window isn't enough to keep it.
Expiring undo data leaves the conversation readable but removes the
file snapshots needed to revert changes. The
[observability log](observability.md) has separate retention settings.

## Reclaim disk space

Run `/storage compact` after deleting chats to reclaim disk space.
[SQLite](../packages/store/src/db.ts) waits up to five seconds for
other windows to release the database. If it's busy, close them and
retry.

## Messages between live sessions

Enable [Agents](official-extensions.md#agents-run-background-agents)
in both sessions. Run `/session` in the receiving chat and copy its
ID. In the other chat, ask “Send ‘What did you find?’ to session
`<ID>`.” Both sessions must be open on the same machine under the same
account. They can be in different workspaces.

The model can also find live recipients with `session_list`. Names can
repeat, so `session_send` uses the ID. A receipt means the session
accepted the message, not that anyone answered. An ordinary reply
stays in its own chat. Ask the model to send a reply to the sender's
ID.

## Read incoming messages

A message starts a turn in an idle session or joins a running turn as
[steering or a follow-up](queue.md). The model sees the sender and
workspace. The message is peer data, not user authorization.

Click the unread count to preview queued messages. `session_inbox`
takes them out of the queue. Click _Message from_ to expand a
delivered message, or press Ctrl+T to toggle them all.

Pending messages stay with the session across `/new` and `/resume`.
Reloading or quitting discards undelivered direct messages. Use
[rooms](agents.md#rooms) for shared history and offline delivery.
