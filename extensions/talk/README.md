# @svarness/talk

[![built with Vite+](https://img.shields.io/badge/built%20with-Vite+-646CFF?logo=vite&logoColor=white)](https://viteplus.dev)
[![tested with Vitest](https://img.shields.io/badge/tested%20with-Vitest-6E9F18?logo=vitest&logoColor=white)](https://vitest.dev)
[![npm version](https://img.shields.io/npm/v/@svarness/talk?color=CB3837&logo=npm&logoColor=white)](https://www.npmjs.com/package/@svarness/talk)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue)](https://github.com/svarness/svarness/blob/main/LICENSE)

[![svarness: a terminal coding agent built with Svelte and OpenTUI](https://raw.githubusercontent.com/svarness/svarness/main/assets/readme-hero.png)](https://svarness.com)

Hold Space to dictate an editable draft or send a voice note directly
to the active chat model.

## Install

```sh
svarness install npm:@svarness/talk
```

In an open session, run `/reload`, then `/extensions` to check the installation.

## Choose a provider

Run `/talk setup`. Deepgram and OpenAI-compatible transcribe into the
composer. Native audio sends the recording using the chat sign-in,
currently GPT-6.3 Astra on OpenAI or Codex. Release Space or press
Enter to send. If your terminal doesn't report releases, use Enter.
Esc cancels. Native transcription needs a CLI with `message_transform`
and the `model_text` option for attachments.

While Astra responds, chat shows `[Voice note]`. Talk asks Astra for
a transcript in the same request. It shows the
transcript as your message and the answer separately. If Astra omits
the transcript, the chat keeps `[Voice note]` and the original reply.

The composer counts down to
[OpenAI’s recording limit](https://developers.openai.com/api/docs/guides/audio-understanding#formats-and-limits)
without cutting the recording short.

Switch providers in F2 → Sandboxes and servers → Talk providers.
Use `/talk status` to check
your settings without recording. See [Talk](https://github.com/svarness/svarness/blob/main/docs/talk.md) for setup and shortcuts.

The package builds [commands.ts](https://github.com/svarness/svarness/blob/main/extensions/talk/src/commands.ts) into the
JavaScript entry in `svarness.extensions`.

[Talk](https://github.com/svarness/svarness/blob/main/extensions/talk/src/store.ts)
keeps endpoints, models and the selected provider in `talk.json`
under `api.config_dir`. Keys are not in that file: Talk stores each
one with `api.secrets` under its provider id and loads them at
startup. The
[host](https://github.com/svarness/svarness/blob/main/packages/app/src/extensions/credentials.ts)
keeps them in its owner-only extension secrets file and masks them in
logs. Keys from an older `talk.json` are not read; enter them again
with `/talk setup`.

[Switching providers](https://github.com/svarness/svarness/blob/main/extensions/talk/src/talk.ts)
keeps other providers’ settings and keys. `/talk forget` turns Talk
off and removes all stored keys, keeping endpoints and models.
Repair invalid JSON in `talk.json` before saving changes.

[Recording](https://github.com/svarness/svarness/blob/main/extensions/talk/src/dictation.ts) uses the composer, meter, key, blur and
status APIs. Disposal cancels the recording.

The provider tests use local servers.

[Build and test with the packed CLI](https://github.com/svarness/svarness/blob/main/extensions/README.md)
