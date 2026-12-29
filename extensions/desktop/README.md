# @svarness/desktop

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/desktop?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/desktop)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Share screenshots with Svarness agents and let them use the mouse and
keyboard when you choose.

## Install

```sh
svarness install npm:@svarness/desktop
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

Run `/desktop status` to check sharing. The npm package includes the
[native helper](https://github.com/svarness/desktop/releases/tag/v0.2.0)
for these systems. No Rust toolchain or install script is needed.

- _Linux x64_: glibc 2.34 or later, Wayland, XDG ScreenCast and
  RemoteDesktop portals, PipeWire and GStreamer with `pipewiresrc`,
  `videoconvert` and `appsink`. The release was built on Ubuntu 24.04.
- _Windows x64 (experimental)_: Windows 10 version 2004 or later,
  Direct3D feature level 11.0 or higher and an interactive desktop.
  _Both modes share all active monitors without a picker._ Input can't
  control elevated applications or the secure desktop.

`svarness update npm:@svarness/desktop` updates the extension and its
helper together. Run `/reload` to use the new installation.

## Share a monitor

- `/desktop view` requests screen access only. Ask the agent to list
  the shared monitors or describe a screenshot.
- `/desktop start` also requests pointer and keyboard access. These
  actions affect your real desktop. Typing goes to the focused window.
- `/desktop` or `/desktop status` reports the current mode.
- `/desktop stop` ends sharing and removes the tools. Switching
  Svarness sessions, unloading the extension or cancelling an active
  desktop action also ends sharing.

Starting either mode replaces the previous session. On Linux, approve
the portal request to make the tools available. The extension sends a
screenshot to the model only when a screenshot tool is called, not as
a continuous stream. The temporary PNG is deleted after reading.

## Tools

`desktop_monitors` lists zero-based indices and screen dimensions.
`desktop_screenshot` returns the latest frame as an image. Specify
`monitor` for screenshots and absolute pointer positions when sharing
multiple monitors.

Control mode adds `desktop_move`, `desktop_click`, `desktop_drag`,
`desktop_scroll`, `desktop_key` and `desktop_type`. Coordinates are
pixels in the original screenshot, relative to that monitor's top
left. The CLI handles desktop scaling. Scrolling acts at the pointer.
Text uses US keyboard positions with Caps Lock off and supports
printable ASCII, tab and newline. A successful input result means the
OS received the action. Allow the app to redraw and take another
screenshot to check the outcome.

## Control for another extension

Desktop provides
[desktop.control](https://github.com/svarness/svarness/blob/main/extensions/desktop/src/control.ts).
A consumer such as Live looks up `api.provided('desktop.control')` at
opt-in and checks for an `acquire` function. Discovery alone starts
nothing. Call `await provider.acquire(signal)` with a fresh signal for
that grant, not the lifetime of the whole extension.

- Desktop waits for the helper to confirm access. With Desktop off,
  only the requesting extension receives tools. An active
  `/desktop start` shares its helper without changing its global
  tools. A view-only session, pending request or private owner cannot
  be replaced through this API.
- The result contains `tools`, a revocation `signal` and an idempotent
  `release()`. Abort the caller signal to cancel pending consent or
  end access. Await `release()` on teardown. Only a privately started
  helper is stopped. Session changes, replacement, unloading and
  `/desktop stop` also revoke retained tool references.
- Cancelling borrowed input discards its result and skips cancelled
  queued actions. The helper finishes any action already sent before
  accepting another. Cancellation cannot undo submitted input.

Live owns explicit user consent, revocation on hang-up or sharing end,
and excluding inherited Desktop tools from its delegates. Browser
video is not consent to native access, which can span all monitors on
Windows. Desktop accepts tabs and newlines.

## Use another helper

[Desktop](https://github.com/svarness/svarness/blob/main/extensions/desktop/src/session.ts)
checks `SVARNESS_DESKTOP_BIN` first, then the matching executable
beside the extension entry, then `desktop` on `PATH` if the package
has no compatible helper. A local `npm run build` only builds the
extension.

If the helper is missing, reinstall the package or download the
[release and SHA256SUMS](https://github.com/svarness/desktop/releases/tag/v0.2.0).
Compare the archive's SHA-256 with its entry before extracting. For
other architectures,
[build from source](https://github.com/svarness/desktop/tree/v0.2.0#build-and-check-from-source)
where supported. Put the executable on `PATH` or set the override to
its absolute path before starting Svarness, for example:

```sh
SVARNESS_DESKTOP_BIN="$HOME/bin/desktop" svarness
```

## Pack a release

[Upstream CI](https://github.com/svarness/desktop/actions/runs/52389057740)
built the Linux and Windows CLIs with `cargo build --locked --release`
from
[the v0.2.0 source](https://github.com/svarness/desktop/tree/2e0bf01be604978d04ab76df49f5b99999d81811).
The helper ships as GitHub archives, not separate npm packages. Both
CLIs travel in one extension tarball, so npm doesn't need optional
packages or a postinstall download.

On the release runner, `pnpm pack` runs
[pack.ts](https://github.com/svarness/svarness/blob/main/extensions/desktop/pack.ts)
after the JavaScript build. It downloads the two archives, checks
their pinned SHA-256 digests before extraction and uses `tar` and
`unzip` to include only the CLIs and their MIT licence. For an
upgrade, match the source tag to the build run and the release asset
digests to `SHA256SUMS` before changing the pins. Inspect both
executable entries in the
[release inventory](https://github.com/svarness/svarness/blob/main/security/inventory.md)
and check the installed helper's `--version` and `serve --help` with
install scripts disabled.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
