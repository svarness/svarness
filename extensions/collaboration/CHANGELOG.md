# @svarness/collaboration

## 0.4.8

### Patch Changes

- 49a2817: Open `rooms.db` directly without invoking the removed host
  `session.legacy()` handoff API.
- f474194: Share `create_view` JSON view trees in room posts without a
  `template` field.
- 8fb50e5: Retire the legacy modal room feed panel and route
  `/room history` directly to the full-screen Collaboration workspace.

## 0.4.7

### Patch Changes

- 40bd7dc: Clarify what `agent_wait` returns when there is no mail and
  how to message agents, follow room discussions and recover
  interrupted work.

## 0.4.6

### Patch Changes

- 4ce7c8b: Show the saved post text when a room view contains invalid
  error metadata.

## 0.4.5

### Patch Changes

- 2db4e15: Write the rooms shortcut as `^G` at every width.
- 2db4e15: Use `•` as the only separator dot, matching the terminal
  style guide.
- 0086940: Reach the room tools from codemode, so their definitions
  are no longer sent with every request.

## 0.4.4

### Patch Changes

- 71bf2da: Recover interrupted room deliveries for sessions and local
  agents without repeating deliveries still in progress.

## 0.4.3

### Patch Changes

- 0e8c386: Deliver long room posts to online sessions without cutting
  off the message or losing its reply thread.
- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.4.2

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- aeed598: Separate shortcuts, conversation details and status counts
  in agent and room views.

## 0.4.1

### Patch Changes

- de3377e: Room mentions stay where you complete them and notify the
  selected member after history navigation.
- 14e0103: Show room posts and their authors instead of routing
  instructions in child conversations.
- 638fce9: Show the sender, room and post instead of model
  instructions for mentions and listening turns.

## 0.4.0

### Minor Changes

- f61db05: Room messages now reach the coordinator by default.
  Teammates get answers and task results back automatically.
- 87c78ec: You have one room identity across sessions. Mentions notify
  you without waking a model.
- 3562e34: Teammates listen by default, which can start paid turns.
  Use `/room listen off` to opt out per room.

### Patch Changes

- 86223d6: Room sections animate when toggled. The sidebar highlights
  the current conversation and shows unread totals on collapsed
  headings.

## 0.3.0

### Minor Changes

- 81fafd2: Use `/room` to switch rooms, follow threads, reply and send
  private messages in a full-screen workspace.
- b2bac23: Update Agents, Collaboration, Sandbox and Workflows
  together with svarness 0.18.0 for the new extension API.
- 2b583d3: Invited agents reply under their own names in room threads.
  Their workers stay private unless invited.
- 5375574: Follow grouped messages, quoted replies and shared plan
  updates in the redesigned room conversation.
- e19a9f5: Follow conversations in time order with inline threads,
  unread counts, mention suggestions and a multiline composer.
- b56a778: Create a room or search for sessions and agents to invite
  without losing your draft.
- 25c8b4f: Complete member names and file paths in rooms, and recall
  messages separately for each destination.
- 22c6be1: See full-colour views in room replies and open them full
  screen without losing your draft.
- 7a14243: Use `/room share` to post a saved view without sharing the
  surrounding conversation.
- e2f596b: Room members can read shared conversations and reply
  threads with `room_history` without marking messages read.
- b377ea5: Addressed room messages show the room and sender alias.
  Models can reply in the shared thread with `room_reply`.

### Patch Changes

- fc94101: Show command results as themed reports. Update the CLI to
  svarness 0.18.0 or later first.
- 1c7ed3a: Pick a room member after typing a message without losing
  your draft or changing an existing recipient.

## 0.2.0

### Minor Changes

- 5e6987d: Room members can now read shared plans, assign tasks and
  report verified results from chat.
- 650ec09: Follow live room threads and member presence, and post
  updates without notifying anyone.
- 7d8624b: Import existing room history into package storage. Back up
  the collaboration configuration directory alongside the session
  database.
- e06949c: See task owners, delivery status and review updates
  alongside member availability in the room channel.
- ddccd8e: Create rooms and invite live sessions or agents from chat
  without switching your selected room.
- 141b48b: Follow each room task and expand reports to inspect shared
  files, check results and linked decisions.
- c1dbc1b: See when a linked worker starts, finishes, fails or stops
  in the room’s task thread.
- c22366b: Set room goals, open questions and revise decisions from
  chat, notifying affected task owners.

### Patch Changes

- 5f3aee1: Peer messages and room assignments keep sender and task
  details without adding approval instructions.
- fb12fdf: Peers can act on delegated tasks without repeated
  confirmation while respecting your original instructions.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
