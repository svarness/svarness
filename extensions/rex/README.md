# @svarness/rex

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=viteplus&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/rex?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/rex)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Run commands in
[Rex](https://www.superlogical.com/rex/docs/automate/cli) from
Svarness chat or a Live call. Rex keeps the panes when you leave.

## Install

Put `rex` on your PATH and start the local server. Tested with Rex
1.0.1. Commands run through `sh -c` on the server.

```sh
svarness install npm:@svarness/rex
```

Run `/reload` and check `/extensions`. The extension gives agents
access to existing local Rex panes, including their scrollback and
input. It doesn't require Live, Desktop or Collaboration.

## Try it

> Start the tests in a new Rex pane, keep working, then tell me how
> they finished.

- `rex_list` lists sessions or the panes in one session.
- `rex_open` opens a session or splits a pane. Supply a command to
  keep its output after exit, or omit it for an interactive shell.
- `rex_read` returns output, process details and program reports. It
  can wait for the program Rex launched.
- `rex_send` queues text in a pane. A shell prompt doesn't tell you
  the exit status of a command sent this way.

See the
[Rex guide](https://github.com/svarness/svarness/blob/main/docs/rex.md)
for background tasks and voice calls.
