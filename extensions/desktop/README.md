# Desktop

Share a Wayland desktop with Svarness agents through the `desktop`
CLI. The extension uses one `desktop serve` process per sharing
session. It doesn't need an MCP server or an API key.

## Try it locally

Build the separate Rust `desktop` project on the machine running your
Wayland session. Put its executable on `PATH` or set
`SVARNESS_DESKTOP_BIN` to the executable's absolute path. For sibling
checkouts, run from the Svarness repository root:

```sh
cargo build --locked --manifest-path ../desktop/Cargo.toml
pnpm --filter @svarness/desktop run build
SVARNESS_DESKTOP_BIN="$PWD/../desktop/target/debug/desktop" \
  svarness -e "$PWD/extensions/desktop/dist/extension.mjs"
```

## Share a monitor

- `/desktop view` requests screen access only. Ask the agent to list
  the shared monitors or describe a screenshot.
- `/desktop start` also requests pointer and keyboard access. These
  actions affect your real desktop. Typing goes to the focused window.
- `/desktop` or `/desktop status` reports the current mode.
- `/desktop stop` ends sharing and removes the tools. Switching
  Svarness sessions, unloading the extension or cancelling an active
  desktop action also ends sharing.

Starting either mode replaces the previous session. Approve the system
portal request to make the tools available. The extension sends a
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
portal received the action. Allow the app to redraw and take another
screenshot to check the outcome.
