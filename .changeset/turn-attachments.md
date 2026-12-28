---
'svarness': minor
---

Replace `ctx.audio.send()` with `ctx.attachments.send(text, part)` for
one-turn Responses API attachments. Extensions now supply the message
text and provider content part. Update Talk alongside the CLI to keep
sending native voice notes.
