# @svarness/live

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/live?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/live)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Talk to GPT-Live, share your screen and ask a Svarness agent to work
in the current workspace.

## Install

```sh
svarness install npm:@svarness/live
```

In an open session, run `/reload`, then `/extensions` to check the
installation.

Live needs a CLI with `ctx.ui.watch_theme` and child tool filtering.
The published `svarness@0.27.0` lacks these APIs. If you upgrade the
CLI in an open session, restart it before running `/live`.

Live follows the terminal theme. Installing Live also installs or
reuses the
[Desktop extension](https://www.npmjs.com/package/@svarness/desktop)
for optional control. Voice and display sharing work without Desktop.

## Start a call

Live needs an OpenAI project API key with Live access. It doesn't use
your Svarness `/login` credentials.

1. Run `/live setup` and paste the key into the masked prompt, or set
   `OPENAI_API_KEY` before launching Svarness. A stored key takes
   precedence. The browser never receives the key.
2. Run `/live` or `/live start` to open a local page on the same
   machine. The private link authenticates the page to this Svarness
   session. Do not share it. If you reload the page, run `/live` again
   for a fresh link.
3. Select _Start call_ and allow microphone access.
   [Live API usage](https://developers.openai.com/api/docs/models/gpt-live-1.2)
   is billed separately from the model you use for Svarness agents.
   Opening the page alone does not start a call.
4. Select _Share display_ to show GPT-Live a screen or window. This
   sends video, not desktop input permissions. Stop sharing to
   continue by voice alone.
5. Select _End call_ to disconnect. `/live status` reports whether the
   local server has a call open. `/live stop` closes the server as
   well. Switching Svarness sessions or unloading the extension also
   disconnects it.

`/live forget` stops Live and removes its key from the Svarness
extension secret store. It doesn't change your environment or `/login`
credentials.

## Desktop control

Sharing starts in _View only_. Choose _Allow control_ and approve any
system prompt. Control can reach beyond the shared window. The agent
can use native screenshots, move the pointer, click, drag, scroll,
type and press keys. You can ask to type and send in one request.
Verify the result in the application.

Choose _View only_, stop sharing or end the call to release control.
Live can borrow an existing `/desktop start` session without stopping
it, but cannot upgrade `/desktop view`.

## Voice preferences

Open F2 → Extensions → Live to choose a
[voice](https://developers.openai.com/api/docs/guides/live-conversations#voice-options),
adjust output volume or describe a preferred accent and tone. Changes
apply to the next call. You can leave the browser page open.

- _Speaking speed_ asks Live to speak slowly, normally, fast or very
  fast. It guides delivery rather than changing playback speed by a
  fixed amount. You can also ask Live to change pace during a call.
- _Reply timing_ controls how soon Live answers when you pause. Choose
  _Wait longer_ if it cuts you off.

## Talk to open sessions

Try “Which Svarness sessions are open?” or “Ask the desktop session
which checks passed and read me its answer.” The hosting session is
the terminal where you ran `/live`. Reaching other open sessions
requires the Agents extension on both sides.

For a question, Live requests a reply to that specific message. A
queued or delivered message is not an answer. When the recipient
replies through the requested route, Live sends the answer to GPT-Live
for speech. Normal chat messages and unrelated peer replies stay in
the terminal. Hanging up closes the reply routes, not the receiving
sessions.

## What gets sent

Your browser sends microphone audio and any shared video to OpenAI
over
[WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc?api=live).
The local server exchanges the connection offer with OpenAI; it
doesn't proxy media.

When GPT-Live
[delegates](https://developers.openai.com/api/docs/guides/live-delegation),
the extension sends transcript context to a child agent using your
current Svarness model and workspace. The agent can run tools and
change files. It doesn't receive the video stream. Say the details it
needs, especially when referring to something on screen. Check
important names and instructions in the transcript: live transcription
can be incomplete.

The agent's answer goes back to GPT-Live for a spoken reply. Ending
the call interrupts pending agent work; it doesn't undo actions
already taken. Svarness can save agent conversations, including
transcript context, in session history.

## Run from a checkout

With workspace dependencies installed, build the extension and its
browser client, then load the entry directly:

```sh
pnpm --filter @svarness/live run build
svarness -e "$PWD/extensions/live/dist/extension.mjs"
```

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
