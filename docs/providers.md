---
title: Providers, login and model choice
description:
  Connect a provider with /login or an API key, choose a model with
  /model, save a default and remove credentials with /logout.
---

# Providers and login

## Connect a provider

Start a [live session](getting-started.md#start-your-first-session),
not `--demo`. The provider list comes from the
[model catalogue](../packages/ai/src/catalog.ts). It includes
providers that support authentication and offer chat models or
[classifiers](settings.md#classifier).

1. Run `/login` in the terminal. Providers with credentials appear
   first, marked `ready` with the credential source.
2. Pick a provider. If it offers several login methods, choose one.
   For an API key, paste it into the masked prompt, not the chat. For
   a sign-in, follow the link or device-code instructions.
3. Choose the chat model with `/model` and the optional classifier
   with F2 → Model → Classifier. Classifier-only providers don't
   appear in `/model`.

A row marked `environment only` has no interactive login here.
[Login methods](../packages/model/src/access/index.ts) include API
keys and [subscription sign-ins](../packages/ai/src/oauth/flows.ts).
Check the provider's terms before using a subscription with a
third-party client.

Direct Anthropic access uses an API key, not a Claude subscription.
Use `/login` → Anthropic to save or replace the key. To switch from a
saved subscription to an environment key, run `/logout anthropic` and
set `ANTHROPIC_API_KEY` before restarting. See
[Anthropic’s authentication policy](https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use).

## Optional cloud SDKs

For Amazon Bedrock, install `@aws-sdk/client-bedrock-runtime`
alongside `svarness`. Vertex AI with Application Default Credentials
or a service account file needs `google-auth-library`. Vertex API keys
and other providers need neither SDK.

For a global npm install, run only the command for your provider, then
restart Svarness:

```sh
npm install -g @aws-sdk/client-bedrock-runtime@3
npm install -g google-auth-library@10
```

For a local npm install, omit `-g` and run the command in the project
where you installed `svarness`.

After restarting, use `/login` → Amazon Bedrock to choose a bearer
token, AWS profile or existing credential chain. For Google Vertex AI,
choose a Google Cloud API key, Application Default Credentials or a
service account file. Then use `/model` to choose a model.

## Use an environment key instead

Set the provider's key in the shell that starts svarness, for example
`OPENAI_API_KEY` or `ANTHROPIC_API_KEY`. You can then use `/model`
without storing the key through `/login`.

`svarness --list-models` prints catalogue IDs, including providers
without credentials. Pass `--model provider/model` and
`--thinking LEVEL` to
[choose for this session](../packages/app/src/settings/launch-model.ts)
without changing the defaults. Run `svarness --help` for level names.

For scripts and CI, `SVARNESS_MODEL=provider/model` overrides the
saved provider and model for requests. An explicit `--model` disables
that override for the run. Neither supplies credentials.

## Choose a model and save a default

To change your model, type `/model` and a space to
[search in the composer](../apps/terminal/src/composer/model-picker.svelte).
To use another provider, sign in with `/login` first.

For example, `/model fireworks deepseek` filters by provider and
model. Use ↑/↓ to browse, Enter to switch, Tab to fill in the full ID
or Esc to close the list without switching.

- _Full picker:_ Run `/model` without a search. It groups models by
  provider and only shows providers with credentials. Filter by name,
  provider or model ID. `◆` marks models that support
  [thinking](thinking.md).
- _Thinking level:_ open F2 → [Model](settings.md#model) to set
  Provider, Model and Thinking.
- _New sessions:_ `/model default` or F2 → Model → Save as default
  saves all three choices. Other open sessions keep their selections.
- _Speed:_ F2 → [Model](settings.md#model) → Speed offers Standard or
  Fast when the active provider and model support it.
- _Saved sessions:_ [resuming](sessions.md) restores the selection;
  [branching](undo-rewind-branch.md) copies it. A session with no
  recorded selection uses the default on first resume.

## Sign out of a provider or remove a login

To log out of an account, run `/logout` and choose a stored
credential, or use `/logout <provider>` with the provider ID. This
removes the local entry. If the provider still appears in `/model`,
check for an environment key. Unset it in your shell and restart
svarness.

## Troubleshoot credentials

- _No provider is set up:_ use `/login` or check that the key is set
  in the shell where you start svarness. A model selection alone isn't
  enough.
- _No credentials for the selected provider:_ reconnect it or pick a
  different provider with `/model`. Check `SVARNESS_MODEL` if the
  header doesn't match your selection.
- _Cannot read or store credentials:_ check the path and error shown
  by `/login`. If the file can't be opened at startup, environment
  keys still work.

### Credential file and permissions

svarness stores logins in `$XDG_CONFIG_HOME/svarness/auth.json`, or
`~/.config/svarness/auth.json` by default. OpenAI's ChatGPT sign-in
also uses a stable installation ID in `auth.json.device` beside it.

- At startup it checks the directory and file, fixes Unix permissions
  to `0700` and `0600` respectively, and refuses symbolic links or a
  different owner where ownership can be checked.
- Login, logout and OAuth refresh use the same `auth.json.lock`
  directory. Each write replaces `auth.json` atomically.

### Key references and shell helpers

In a stored API key, use `$NAME` or `${NAME}` to reference a variable.
Use `$$` for a literal `$` and `$!` for a literal leading `!`.

A key starting with `!` runs the rest as a shell command when the key
is requested, not when accounts are listed. Its trimmed output is the
key. Only use commands you trust. The credential store reuses the
helper result until a credential write or a reload.

## Configure prompt caching

In F2 → [Requests and caching](settings.md#requests-and-caching),
choose Prompt cache: Off, 5 minutes (default) or 1 hour. This is a
request to the provider, not a guarantee of how long it keeps data.

- With caching enabled, svarness passes the session ID and retention
  setting to the model runtime for replies, names, suggestions and
  summaries. Each agent uses its own session ID.
- Depending on the provider, the runtime uses the ID for OpenAI's
  `prompt_cache_key` or the Codex session header, or applies the
  retention setting at Anthropic-style cache breakpoints.
- Off disables prompt caching and omits the conversation's cache ID.

Source: [login panel](../apps/terminal/src/login-panel.svelte),
[model choices](../packages/app/src/models/choices.ts),
[session defaults](../packages/app/src/settings/session-model.svelte.ts),
[model selection](../packages/model/src/index.ts),
[credential file](../packages/model/src/access/auth-file.ts),
[key resolution](../packages/model/src/access/credentials.ts) and
[request options](../packages/model/src/request/options.ts).
