# @svarness/agents

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/agents?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/agents)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run background agents in svarness. Ask them to review code, change
files in a Git worktree or delegate checks to their own workers.

## Install

```sh
svarness install npm:@svarness/agents
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

## Agents and messaging

> Ask an agent named reviewer to check the API diff without editing
> files. Send me the findings while I work on the tests.

- Open `/agents` to inspect, message or stop an agent. Use
  `/agents reviewer` to open its conversation. If several saved agents
  match and none is live, choose one by session ID.
- Open `/agent-tree` to follow the
  [live team](https://github.com/svarness/svarness/blob/main/extensions/agents/src/delegation-feed.ts).
  Select a worker to inspect its task and spawn call.
- See
  [Agents](https://github.com/svarness/svarness/blob/main/docs/agents.md)
  for tool arguments, workspaces, saved sessions and delivery status.

## Preferences

In F2 →
[Agents](https://github.com/svarness/svarness/blob/main/extensions/agents/src/preferences.ts),
set _Agents at once_ to limit concurrent model work across all levels
(default 4). _Finished branch_ defaults to _Pull request, else ask_.
An automatic commit can put the first task line in the PR title.
Select _Keep the branch_ to skip publishing and the merge prompt. See
[Landing a branch](https://github.com/svarness/svarness/blob/main/docs/agents.md#landing-a-branch).
