---
title: Desktop (/desktop)
description:
  Share screenshots with an agent or allow mouse and keyboard input
  from a terminal session.
---

# Desktop

Install Desktop for use without a voice call. [Live](live.md) also
installs Desktop for optional control.

```sh
svarness install npm:@svarness/desktop
```

Run `/reload`, then `/desktop status`. The package includes a helper
for Linux x64 with Wayland and experimental support for Windows x64.
See [system requirements](../extensions/desktop/README.md#install).

## Share your desktop

- Run `/desktop view` for screenshots. Ask the agent to describe a
  window. It receives a screenshot on request, not a video stream.
- Run `/desktop start` to allow pointer and keyboard input too. Input
  goes to your real desktop. Check which window has focus.
- Run `/desktop stop` to end sharing.

On Linux, approve the system prompt and choose what to share. On
Windows, all active monitors are shared without a picker.
