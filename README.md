# svarness — Svelte + Harness

![svarness: a terminal coding agent built with Svelte and OpenTUI](assets/readme-hero.png)

[![CI](https://img.shields.io/github/actions/workflow/status/svarness/svarness/ci.yml?branch=main&label=CI)](https://github.com/svarness/svarness/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/svarness)](https://www.npmjs.com/package/svarness)
[![npm downloads](https://img.shields.io/npm/dm/svarness)](https://www.npmjs.com/package/svarness)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Node 26.4+](https://img.shields.io/badge/node-26.4%2B-5fa04e?logo=nodedotjs&logoColor=white)](https://nodejs.org)
[![Svelte 5](https://img.shields.io/badge/Svelte-5-ff3e00?logo=svelte&logoColor=white)](https://svelte.dev)

svarness is an open-source terminal coding agent built with Svelte and
OpenTUI. Ask it to fix a bug, inspect the diff and run your tests.
Then [replay the task](https://svarness.com/docs/workflows) to find
out whether a cheaper model or a second reviewer could do it better.

## Install and run

With [Node.js](https://nodejs.org) 26.4 or later, open a terminal in
your project and run:

```sh
npx svarness@latest
```

Choose a provider with `/login` and a model with `/model`. To try the
[offline tour](https://svarness.com/docs/getting-started#try-the-offline-demo)
without an account, run `npx svarness@latest --demo`.

For a command you can use from any project:

```sh
npm install -g svarness
svarness "Explain this project"
svarness -p "Review my changes"    # print one reply and exit
svarness --resume                 # continue a saved conversation
svarness docs "voice input"       # search the offline guides
```

## Try a task

> Find the cause of the failing test. Make the smallest fix, run the
> test again and show me the diff.

- Type `@` to attach a file path. Use `! git status` to share command
  output or `!! git status` to keep it local.
- Open the [diff](https://svarness.com/docs/diff-review) in the reply.
  Use [`/undo`](https://svarness.com/docs/undo-rewind-branch) to
  revert the edits or `/fork` to try a different approach.
- Ask to save a [project skill](https://svarness.com/docs/skills) if
  you want to reuse the approach.

## Install extensions

Ask in a live chat:

> Install Agents so two reviewers can message each other. Add
> Collaboration so I can join a shared room.

Run `/reload` and check `/extensions`. Ask for two reviewers, open
`/room review` and invite them with `/room invite`.

[Browse extensions](https://svarness.com/extensions) for Git, SQLite,
dictation, MCP, sandboxes and workflow comparisons. Installation is
[global by default](https://svarness.com/docs/installing-extensions);
ask for “this project only” to limit the scope.

## Safety

Live chat sends conversation history and tool results to your model.
Local tools run as you.
[Shell commands](https://svarness.com/docs/shell) inherit your
environment, including credentials. Check what commands print: log
redaction doesn't change what the model receives. Live model calls,
including replay trials, can cost money.

[Project trust](https://svarness.com/docs/trust) ·
[Security review](https://github.com/svarness/svarness/blob/main/security/README.md)

## Learn more

[Getting started](https://svarness.com/docs/getting-started) ·
[Commands](https://svarness.com/docs/commands) ·
[Settings](https://svarness.com/docs/settings) ·
[Examples](https://svarness.com/docs/examples) ·
[Write an extension](https://svarness.com/docs/custom-extensions)

From a [source checkout](https://github.com/svarness/svarness), run
`pnpm install --frozen-lockfile`, then `pnpm run start`.
