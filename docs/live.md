---
title: Live (/live)
description:
  Talk to GPT-Live in a browser, share a window or display and ask an
  agent to work in the current workspace.
---

# Live

Install Live with svarness 0.28.0 or later. The installer also
installs or reuses [Desktop](desktop.md) for optional control.

```sh
svarness install npm:@svarness/live
```

Run `/reload` after installation. If you upgraded the CLI, restart it.

## Start a call

1. Run `/live setup` to save an OpenAI API key with Live access, or
   set `OPENAI_API_KEY` before starting svarness. Calls use separate
   [OpenAI API billing](https://developers.openai.com/api/docs/models/gpt-live-1.2).
2. Run `/live`, choose _Start call_ and allow microphone access.
3. Choose _Share display_ to send video to OpenAI. Sharing starts in
   _View only_. Choose _Allow control_ to let the agent use native
   screenshots, mouse and keyboard. Access can extend beyond the
   window you share.
4. Choose _View only_ to revoke control, or _End call_ to disconnect.
   Run `/live stop` to close the local server too.

[Voice preferences, delegation and what gets sent](../extensions/live/README.md)
