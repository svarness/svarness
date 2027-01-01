---
title: Talk
description:
  Dictate an editable draft or send a voice note to the active chat
  model.
---

# Talk

[Install Talk](official-extensions.md#talk-voice-input-and-dictation)
to dictate messages instead of typing or send a voice note. Run
`/talk setup` to choose where your recording goes. To disable both
`/talk` and its shortcut, use
[F2 → Extensions](settings.md#extensions) and run `/reload`. The
offline demo does not load Talk.

- _Deepgram_ and _OpenAI-compatible_ transcribe speech into an
  editable draft. Enter sends the text.
- _Native audio_ sends the recording to the active chat model as soon
  as you stop. It does not send or replace your draft. No
  transcription service or separate Talk key is involved.

Switch providers in F2 → Extensions → Talk. Selecting one turns the
others off without clearing their settings. Use `/talk status` to
check the destination before recording.

## Shortcuts

- Hold Space for 300 ms to record; release to stop. A quick tap is
  still a space. If the terminal doesn't report key releases, press
  Enter to send a voice note. Only dictation treats a 180 ms gap in
  repeated plain spaces as a release.
- `/talk` starts recording without holding; Space or Enter stops it.
  Esc or losing composer focus cancels either way, including while
  dictation is still transcribing.
- In dictation, words go in at the caret, spaced from the text around
  them. Text that may still change is replaced in place; confirmed
  text stays. Edits you make to the text being dictated are kept.
  Nothing is sent: the draft waits for Enter.
- While recording, the cursor becomes a
  [volume bar](../apps/terminal/src/extensions/meter.ts): low and
  muted when quiet, taller and brighter as you speak.
- Audio is not written to disk.

| Command        | Does                                              |
| -------------- | ------------------------------------------------- |
| `/talk setup`  | Select a provider and configure it; turns Talk on |
| `/talk on`     | Turn Talk on with the saved provider              |
| `/talk off`    | Turn Talk off; keys are kept                      |
| `/talk forget` | Turn Talk off and remove every stored key         |
| `/talk status` | Show the provider, destination and availability   |

## Native audio

Choose GPT-6.3 Astra on OpenAI or OpenAI Codex in the main chat, then
select _Native audio_ in `/talk setup`. Talk uses the chat provider's
sign-in. If the chat is busy or the model does not support audio, Talk
does not record or fall back to dictation.

The composer counts down the audio captured against
[OpenAI’s 20-minute limit per recording](https://developers.openai.com/api/docs/guides/audio-understanding#formats-and-limits).
At the limit, Talk keeps recording without truncating or sending.
`/talk status` also shows the limit. Talk sends the WAV as an
[attachment](extension-ui.md#send-an-attachment) for the current turn
only.

Chat shows `[Voice note]` while Talk waits for Astra to transcribe
your words. The instructions stay out of chat and history. When Astra
returns a marked transcript, it replaces the voice note in chat and
saved history. The answer stays in the assistant message. If Astra
answers without a transcript, you see `[Voice note]` and the original
reply. Check the transcript for misheard words.

## Dictation providers

Change the endpoint in `/talk setup` to use another server that speaks
the same protocol.

| Provider            | Protocol                                                 | Default endpoint, model                      | Environment key                           |
| ------------------- | -------------------------------------------------------- | -------------------------------------------- | ----------------------------------------- |
| `deepgram`          | Websocket, raw PCM, words as you speak                   | `wss://api.deepgram.com/v1/listen`, `nova-3` | `DEEPGRAM_API_KEY`                        |
| `openai-compatible` | One WAV upload to `/audio/transcriptions` after you stop | `https://api.openai.com/v1`, `whisper-1`     | `OPENAI_API_KEY`, only for api.openai.com |

`openai-compatible` also covers servers that copy OpenAI's endpoint,
for example Groq, LM Studio or a local `whisper.cpp` server. Its key
is optional; a `localhost` or `127.0.0.1` endpoint keeps audio on this
machine.

## Dictation API keys

Keys typed in `/talk setup` are masked and stored in the host's
[extension secrets](extension-api.md#store-a-secret), in
`extension-secrets.json` beside `auth.json`
(`$XDG_CONFIG_HOME/svarness`, default `~/.config`), with the same
rules: directory 0700, file 0600, not a symlink, owned by you. A
stored key is used before an environment key. `/talk status` names
where the key comes from and never shows it. The
[log redactor](../packages/app/src/observe.ts) reads stored keys even
when Talk is disabled or absent.

## Recording

The terminal records with PipeWire's `pw-record` (mono, 16-bit, 16
kHz), so it needs Linux with PipeWire. It runs under coreutils'
`stdbuf -o0` when that is installed, so audio arrives every ~10 ms
instead of every 128 ms.
