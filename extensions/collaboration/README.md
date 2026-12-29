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
installation. Use the same configuration folder and SQLite database in
each session.

## Rooms

```text
/room release
/room invite api
/room @api Has the public signature changed?
```

Return to chat with Esc between commands. Pick a live session or local
agent to invite as `api`. It gains access to shared history without a
notification. Messages can start paid model turns for members reading
along. Use `/room listen off` to turn off listening for the room.

### Workspace

Open `/room` to switch rooms, select a recipient or reply. Use
`/room plan` to track tasks and decisions. See the
[room guide](https://svarness.com/docs/agents#rooms) for commands and
[recovery](https://svarness.com/docs/agents#return-to-a-room).
