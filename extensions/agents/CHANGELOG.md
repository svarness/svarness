# @svarness/agents

## 0.3.8

### Patch Changes

- ffa8c48: Stop passing the removed `include_legacy` option when
  loading extension mailbox history.

## 0.3.7

### Patch Changes

- 40bd7dc: Clarify what `agent_wait` returns when there is no mail and
  how to message agents, follow room discussions and recover
  interrupted work.
- 3a7f5f4: Distinguish same-named saved agents by session ID in
  history, usage and the agents panel. When several saved agents match
  `/agents name`, let the user choose which to resume.

## 0.3.6

### Patch Changes

- 5402eba: Tell agents to end their turn when all they have left to do
  is wait for a reply. Replies start a new turn automatically.

## 0.3.5

### Patch Changes

- 5c93b14: Agent pull requests use the first commit subject written by
  the agent. When only an automatic commit exists, the title uses the
  first line of the task with known secrets masked, and the
  description lists the changed files.

## 0.3.4

### Patch Changes

- 2db4e15: Use `•` as the only separator dot, matching the terminal
  style guide.

## 0.3.3

### Patch Changes

- d94c03f: Allow sessions and delegated agents to send messages longer
  than 1,500 characters.
- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.3.2

### Patch Changes

- 734a33e: Show a package-specific preview image and short name in the
  extension catalogue.
- aeed598: Separate shortcuts, conversation details and status counts
  in agent and room views.

## 0.3.1

### Patch Changes

- a1e0cc0: Show agent messages and change counts without relying on
  the wording of model instructions.
- 008dd83: Show extension notices independently and identify installed
  packages by name in model prompts.
- 78b0550: Mask session secrets in agent tasks and spawn commands
  shown by `/agent-tree`.

## 0.3.0

### Minor Changes

- b4fa643: Extensions that request an agent reply can receive
  generated views alongside the text fallback.
- 6d7cc80: Extensions can address individual agents and receive their
  answers separately from private team messages.
- b2bac23: Update Agents, Collaboration, Sandbox and Workflows
  together with svarness 0.18.0 for the new extension API.
- b377ea5: Addressed room messages show the room and sender alias.
  Models can reply in the shared thread with `room_reply`.

## 0.2.0

### Minor Changes

- ba910d3: Complete live and saved agent names and edit concurrency
  and finished-branch preferences in F2.
- e62863a: Share a linked worker’s first turn status without sending
  its name, task or messages.
- e361c05: Let an agent message a designated live session directly
  while still reporting to its parent.
- 193901d: Use `/agent-tree` to follow live workers, inspect their
  tasks and see which lead started each one.
- 6328afa: Agents can delegate to their own workers and report
  findings back without joining a room.

### Patch Changes

- 77bce81: Long messages now identify the right mailbox. Switching
  sessions cancels a pending branch merge question.
- 5f3aee1: Peer messages and room assignments keep sender and task
  details without adding approval instructions.
- fb12fdf: Peers can act on delegated tasks without repeated
  confirmation while respecting your original instructions.

## 0.1.0

### Minor Changes

- a543b93: Install this extension separately with `svarness install`
  and run `/reload` to use it in an open session.
