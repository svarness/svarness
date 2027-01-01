---
title: Settings (F2) and themes
description: The settings panel, its fields and the theme selector.
---

# Settings

Press F2 or run `/settings`. Type part of a label to search across
[sections](../packages/app/src/settings/sections.ts) and extensions.
Esc clears the filter, then closes the panel.

- Up and Down select a row. Enter opens a section or edits a field.
- Left and Right change a choice. PageUp and PageDown jump between
  sections.
- Choices save immediately. See
  [database location](sessions.md#where-settings-and-sessions-are-stored).

## Model

Provider, Model and Thinking apply to the current session. Select
_Save as default_ and press Enter to use all three for new sessions.
This runs the same save as [`/model default`](providers.md) in
[session-model.svelte.ts](../packages/app/src/settings/session-model.svelte.ts).
If the model doesn't support your preferred Thinking level, F2 and the
dashboard show the [supported level](../packages/ai/src/helpers.ts)
used for requests. [Personal role](#personal-role) is shared across
sessions and projects.

_Speed_ appears for
[supported provider and model pairs](../packages/model/src/request/speed.ts).
Fast costs more or uses more of your allowance. Check your plan:
[Codex](https://developers.openai.com/codex/speed),
[OpenAI API](https://developers.openai.com/api/docs/guides/priority-processing)
or
[Anthropic](https://platform.claude.com/docs/en/build-with-claude/fast-mode).
Some Anthropic models require preview access.

Speed saves immediately for the active provider and model across
sessions and projects. A saved Codex speed applies only to Codex
models without their own choice.
[Requests](../packages/model/src/request/options.ts) use the speed of
the model handling them, including suggestions, session names and
summaries. Standard leaves the provider's speed options unset.
Changing Speed doesn't change Thinking.

| Setting    | Values                                           | Default      | Notes                                                                                  |
| ---------- | ------------------------------------------------ | ------------ | -------------------------------------------------------------------------------------- |
| Provider   | any configured provider                          | first set up | Blank uses the first with credentials (see providers)                                  |
| Model      | that provider's model                            | choose one   | Tool-capable models only; see [overrides](providers.md#use-an-environment-key-instead) |
| Thinking   | Off, Minimal, Low, Medium, High, Extra high, Max | Off          | Only levels the model accepts (see thinking)                                           |
| Speed      | Standard, Fast                                   | Standard     | Only on supported models                                                               |
| Classifier | Off, provider/model                              | Off          | Shared across sessions and projects                                                    |

### Classifier

F2 → Model → Classifier is independent of the chat model. Leave it
_Off_ (the default) for local keyword searches and normal room
listening. If you choose a [connected provider](providers.md), these
requests go to that provider and can cost money:

- [Context sidecar](context-sidecar.md): When `context_search` finds
  multiple matches, the classifier can reorder them using only the
  query, titles and snippets. `context_get` is unchanged.
- [Codemode](commands.md#find-and-call-tools-in-codemode):
  `search_tools` can put one tool first based on the query and the
  paths and descriptions of currently visible tools. Exact path
  lookups stay local. If the classifier picks nothing or fails, you
  get the usual keyword results. Search never runs a tool or changes
  which tools are available.
- [Room listening](agents.md#let-teammates-read-along): Collaboration
  can send an indirect post and shared room context to check whether
  it affects a listener's responsibilities or work. It skips waking
  the listener for clearly unrelated posts.
- Extensions can use `ctx.session.classify` to
  [ask questions](extension-sessions.md#classify-data) about data they
  supply.

### Personal role

F2 → Model → **Personal role** opens
`$XDG_CONFIG_HOME/svarness/role.md` (default:
`~/.config/svarness/role.md`). If missing, the editor shows the
default role. Ctrl+S creates or saves the file; Esc leaves it
unchanged. You can also ask the session agent to change your role. It
uses the normal file tools. Each new turn reads the file; deleting it
or leaving it blank restores the default. Only the Role section
changes, not tool guidance or project instructions. See
[role-file.ts](../packages/model/src/role-file.ts).

## Trust and permissions

| Setting         | Values                      | Default | Notes                                                                            |
| --------------- | --------------------------- | ------- | -------------------------------------------------------------------------------- |
| Project trust   | Ask, Always, Never          | Ask     | Whether the folder may load extensions. A saved [trust](trust.md) decision wins. |
| Hidden env vars | name globs, comma separated | none    | Matching variables are omitted from local commands (shell)                       |

## Turns and queue

| Setting                | Values                      | Default       | Notes                                                                                    |
| ---------------------- | --------------------------- | ------------- | ---------------------------------------------------------------------------------------- |
| Steering delivery      | All together, One at a time | All together  | Deliver [steering messages](queue.md#delivery) together or one per tool step.            |
| Queue delivery         | One at a time, All together | One at a time | After a reply, send one message per turn or join them. Ctrl+Enter sends them together.   |
| Next-prompt suggestion | On, Off                     | Off           | `/suggest on` adds a request per turn. Tab accepts the prompt. `/suggest off` stops it.  |
| Name sessions          | On, Off                     | On            | One extra request per session to name it from its first exchange; a `/name` name is kept |

## Context and compaction

Context window is saved per provider and model. On the next request,
Svarness uses it to budget the reply. The meter and automatic
compaction use that request's window. Blank restores the default:
872,000 tokens for
[`openai-codex/gpt-6.3-astra`](https://developers.openai.com/codex/models),
the bundled catalogue value otherwise. A larger window can cost more
and does not raise the provider's limit.

| Setting               | Values                                             | Default            | Notes                                                                                                                  |
| --------------------- | -------------------------------------------------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Context window        | Positive whole number of tokens, or blank to reset | Model default      | Input and reply budget for the selected provider and model                                                             |
| Compact automatically | 16k left (default), 32k left, 64k left, Off        | 16k left (default) | Compact once fewer tokens of the window are left, also during a turn; one extra request each time (see compaction)     |
| Keep when compacting  | 20k kept (default), 10k kept, 40k kept, 80k kept   | 20k kept (default) | Recent tokens a compaction leaves unsummarised; a longer turn keeps its request and latest tool calls (see compaction) |
| Context sidecar       | On, Off                                            | On                 | Store oversized tool output for search                                                                                 |
| Project context       | On, Off                                            | On                 | Send this workspace's AGENTS.md and skills to the model; see skills                                                    |

## Requests and caching

| Setting          | Values                             | Default             | Notes                                                                                                                                                             |
| ---------------- | ---------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt cache     | 5 minutes (default), 1 hour, Off   | 5 minutes (default) | Requested cache duration where supported. Providers may cache automatically or use a different duration (see [providers](providers.md#configure-prompt-caching)). |
| Request timeout  | Default, 1, 2, 5, 10, 30 minutes   | Default             | How long to wait for the provider to answer a model request; the default sets no explicit timeout, so the provider and network limits decide                      |
| Request retries  | 2 retries, None, 1, 4, 8           | 2 retries           | Retries on network, rate-limit and server errors with backoff; the default is 2, and the AWS SDK uses its own                                                     |
| Max reply length | Model max, 4k, 8k, 16k, 32k tokens | Model max           | Most tokens in one reply, thinking included; the default is the provider's output limit, reduced to fit the space left in the context window                      |
| HTTP proxy       | http:// or https:// URL            | none                | Model requests go through it; blank uses `HTTP_PROXY` and `HTTPS_PROXY`; a password in the URL is saved with the settings                                         |
| Block images     | On, Off                            | Off                 | Send no images to the model; each becomes a note (see images)                                                                                                     |
| Resize images    | On, Off                            | Off                 | Shrink images that exceed the pixel limit or reach the base64 size limit (see [Images](images.md))                                                                |

Request settings apply to replies, agents and side requests. Names,
suggestions and compaction summaries use their own reply limits.
Provider and network limits still apply. Bedrock uses the AWS SDK's
own timeouts and retries. See
[request options](../packages/model/src/request/options.ts) and
[Bedrock](../packages/ai/src/bedrock.ts).

## Data and retention

| Setting            | Values                                 | Default | Notes                                                                                                  |
| ------------------ | -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------ |
| Database folder    | An absolute path                       | default | [Change the database folder](sessions.md#where-settings-and-sessions-are-stored) on reload or restart. |
| Keep sessions for  | 30, 90, 180, 365 days, Forever         | Forever | [Expire inactive chats](sessions.md#session-retention) and their usage at startup.                     |
| Keep undo data for | 7, 30, 90, 180 days, Forever           | Forever | Remove saved file snapshots without deleting the chat.                                                 |
| Keep events for    | 7, 14, 30, 90, 180, 365 days, No limit | 14 days | Older events and eval run labels are deleted at startup; No limit keeps them (see observability)       |
| Most events kept   | 10,000, 100,000, 500,000, 1,000,000    | 100,000 | Only the newest this many events are kept (see observability)                                          |

## Image display

These [display settings](../packages/app/src/settings/fields.ts) are
separate from Block images and Resize images under Requests and
caching.

| Setting           | Values                   | Default  | Notes                                                                                                            |
| ----------------- | ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------- |
| Show images       | On, Off                  | On       | Hide all [image previews](images.md#image-previews) without losing individual choices                            |
| Transcript images | On, Off                  | On       | Messages and tool results                                                                                        |
| Composer images   | On, Off                  | On       | Draft thumbnails and Markdown preview                                                                            |
| File images       | On, Off                  | On       | Side panel, Markdown files and `@` picker                                                                        |
| Extension images  | On, Off                  | On       | Image and Markdown nodes in extension views                                                                      |
| Remote images     | On click, Automatic, Off | On click | Automatic contacts the image host when a preview renders, including in incoming replies. Off shows text instead. |

## Appearance

| Setting               | Values                             | Default   | Notes                                                                                                                               |
| --------------------- | ---------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Theme                 | built-in and personal palettes     | Midnight  | Also F6 / `/theme`                                                                                                                  |
| Git status            | Accent, Muted, Plain, Off          | Accent    | Branch and [Git counts](sessions.md#read-git-counts-in-the-composer) on the composer border. Plain uses the normal text colour.     |
| Git diff              | Off, Colour, Accent, Muted, Plain  | Off       | Tracked lines added and removed since `HEAD`, e.g. `+296 -89`. Colour uses the theme’s addition and deletion colours.               |
| Activity              | Compact, Expanded                  | Compact   | Compact folds diffs and saved check output. Commands, reads and skills remain. Click Diagnostics for the [per-file report](lsp.md). |
| Scroll                | On, Off, Navigator                 | On        | Off hides the transcript scrollbar without disabling scrolling. Navigator marks your prompts.                                       |
| Status badges         | Solid, Padded, Soft, Quiet         | Solid     | Preview the style on the selected value. Applies to [inline statuses](components.md#inline-directives) in all replies.              |
| Inline diff           | 6, 12, 24 lines, Full              | 12 lines  | Lines per edit, lines of command output shown from the end, and lines of your own message shown before it folds                     |
| Panel width           | 40%, 45%, 50%, 55%, 60%            | 55%       | File preview and [Diff Review](diff-review.md), pinned or floating. Below 110 columns they use the available width.                 |
| Widget width          | 42, 60, 72, 90 cols                | 60 cols   | Preferred width of the terminal column for [pinned widgets](widgets.md#pinned-widgets) and the live trace.                          |
| Reduce motion         | Off, On                            | Off       | Skip animations without changing the saved Splash or Title spinner choices.                                                         |
| Splash                | On, No animation, Off              | On        | The svarness sign and start-up facts in an empty conversation; while On, the mouse over the sign pushes its characters aside        |
| Desktop notifications | Unfocused, Always, Off             | Unfocused | Desktop alerts when a reply finishes or a question needs your input                                                                 |
| Show in notifications | Status, Session, Preview           | Status    | What [desktop notifications](#desktop-notifications) show                                                                           |
| Tab title             | On, Off                            | On        | Terminal tab title: state, session name, project (see below)                                                                        |
| Title spinner         | ◔ ◑ ◕, ⠋ ⠙ ⠹, / - \\, No animation | ◔ ◑ ◕     | The tab title's glyph while working                                                                                                 |
| Spinner speed         | 250ms, 500ms, 1s                   | 1s        | Time per spinner frame                                                                                                              |

### Reduce motion

Turn on Reduce motion for immediate transitions, a still splash and a
steady `●` while working. Turn it off to restore your animation
choices.

### Desktop notifications

Allow [notifications](../apps/terminal/src/desktop-notifications.ts)
in both the terminal and desktop settings. If your terminal doesn't
report focus changes, choose Always instead of Unfocused.

Choose _Show in notifications_ in F2. Alerts may appear on your lock
screen.

- _Status_ shows when input is needed or a reply finishes or fails.
  Replies include elapsed time from one second and a count of files
  edited through the file tools, if any.
- _Session_ adds the project folder name and session name.
- _Preview_ also shows a short excerpt from the end of the reply or
  the first question. Masked questions and failure messages stay
  hidden.

### Terminal tab title

The [tab title](../packages/presentation/src/tab-title.ts) shows the
session name and project. A spinner means work is running, `◉` means a
question is waiting for you and `○` means idle. An
[interactive view](extension-ui.md#interactive-views) can temporarily
replace the session name.

### Change the theme

Press F6 or run `/theme`. Move through the
[palettes](../packages/presentation/src/theme/palettes.ts) to preview
them. Press Enter or click to save, or Esc to cancel.

If the terminal reports its background colour, svarness
[matches it to the theme](../apps/terminal/src/terminal-background.svelte.ts)
during previews and restores the original on exit. The terminal
emulator controls the font and ligatures.

## Extensions

F2 → Extensions shows one row per extension. Extensions with settings
display `On ›` and open their settings page on Enter, with an
`Enabled` switch at the top; Esc goes back. For sandbox choices and
image probe results, see [Sandboxes](sandboxes.md#settings).

In a live session, F2 → Extensions lists
[extension files](installing-extensions.md#turn-extensions-on-or-off)
and
[installed package entries](installing-extensions.md#install-an-npm-extension).
All default to On. Left / Right toggles extensions without settings
inline, or the `Enabled` switch inside an extension's page. A `*`
means the change is saved but pending: run `/reload` or restart. Off
skips startup, including the extension's commands and tools.
`/extensions` shows both the current and pending states.

Source:
[switches](../packages/app/src/settings/extension/settings.svelte.ts),
[rows](../packages/app/src/settings/rows.ts) and
[startup](../apps/terminal/src/extensions/index.ts).

## Personal themes

Ask the harness to make a
[theme extension](extension-ui.md#register-a-theme), then run
`/reload` in the terminal and choose its name in `/theme`. If the
saved theme is unavailable, the terminal displays `Midnight`.
