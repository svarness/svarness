---
title: Settings (F2) and themes
description: The settings panel, its fields and the theme selector.
---

# Settings

F2 or `/settings` opens the panel. Rows sit under section headings:
Model, Trust and permissions, Turns and queue, Context and compaction,
Requests and caching, Data and retention, Image display, Appearance
and [Extensions](#extensions). Folded headings show a short
description. On narrow screens it appears below the selected heading.
Help appears below the selected setting, with commands, environment
variables and paths in the theme's syntax colours. Up / Down move,
Left / Right change a choice, Enter edits text, Esc closes. The
sections start folded, and one is open at a time: on a heading, Enter
or Left / Right folds or unfolds its section, unfolding one folds the
one that was open, and PageUp / PageDown jump to the previous or next
heading; a click on a heading folds it too. The rows of a section come
and go a row at a time. The open section stays open until the app
exits. Typing filters rows by label across folded sections and
extension groups, without headings (Space types a space; Esc clears
the filter first). Choices save immediately. Fields:
[packages/app/src/settings/settings.svelte.ts](../packages/app/src/settings/settings.svelte.ts),
sections:
[packages/app/src/settings/sections.ts](../packages/app/src/settings/sections.ts).

**Personal role** opens `$XDG_CONFIG_HOME/svarness/role.md` (default:
`~/.config/svarness/role.md`). If missing, the editor shows the
default role. Ctrl+S creates or saves the file; Esc leaves it
unchanged. You can also ask the session agent to change your role. It
uses the normal file tools. Each new turn reads the file; deleting it
or leaving it blank restores the default. Only the Role section
changes, not tool guidance or project instructions. See
[role-file.ts](../packages/model/src/role-file.ts).

### Model

Provider, Model and Thinking apply to the current session. Select
_Save as default_ and press Enter to use all three for new sessions.
This runs the same save as [`/model default`](providers.md) in
[session-model.svelte.ts](../packages/app/src/settings/session-model.svelte.ts).
If the model doesn't support your preferred Thinking level, F2 and the
dashboard show the [supported level](../packages/ai/src/helpers.ts)
used for requests. Switching models keeps your preference. Personal
role is shared across sessions and projects.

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

Choose a classifier from a [connected provider](providers.md) to let
extensions [ask questions](extension-sessions.md#classify-data) about
data they supply. These requests can cost money. Choosing _Off_ stops
new requests without changing the chat model.

### Trust and permissions

| Setting         | Values                      | Default | Notes                                                                            |
| --------------- | --------------------------- | ------- | -------------------------------------------------------------------------------- |
| Project trust   | Ask, Always, Never          | Ask     | Whether the folder may load extensions. A saved [trust](trust.md) decision wins. |
| Hidden env vars | name globs, comma separated | none    | Matching variables are omitted from local commands (shell)                       |

### Turns and queue

| Setting                | Values                      | Default       | Notes                                                                                    |
| ---------------------- | --------------------------- | ------------- | ---------------------------------------------------------------------------------------- |
| Steering delivery      | All together, One at a time | All together  | Deliver [steering messages](queue.md#delivery) together or one per tool step.            |
| Queue delivery         | One at a time, All together | One at a time | After a reply, send one message per turn or join them. Ctrl+Enter sends them together.   |
| Next-prompt suggestion | On, Off                     | Off           | One extra request per turn for a prompt Tab takes                                        |
| Name sessions          | On, Off                     | On            | One extra request per session to name it from its first exchange; a `/name` name is kept |

### Context and compaction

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

### Requests and caching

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

### Data and retention

| Setting            | Values                                 | Default | Notes                                                                                                                                                                                             |
| ------------------ | -------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database file      | An absolute path                       | default | Saved as `database_path` in `config.json` beside `auth.json`, not in the database. The row shows the path in use and its source; a change applies from `/reload` or the next start (see sessions) |
| Keep sessions for  | 30, 90, 180, 365 days, Forever         | Forever | Sessions not saved for this long are deleted at startup, with their turns, messages and usage rows; Forever deletes nothing (see sessions)                                                        |
| Keep undo data for | 7, 30, 90, 180 days, Forever           | Forever | The file contents a turn kept for `/undo` and diffs are dropped from sessions not saved for this long; the session stays (see sessions)                                                           |
| Keep events for    | 7, 14, 30, 90, 180, 365 days, No limit | 14 days | Older events and eval run labels are deleted at startup; No limit keeps them (see observability)                                                                                                  |
| Most events kept   | 10,000, 100,000, 500,000, 1,000,000    | 100,000 | Only the newest this many events are kept (see observability)                                                                                                                                     |

### Image display

These [display settings](../packages/app/src/settings/image-fields.ts)
are separate from Block images and Resize images under Requests and
caching.

| Setting           | Values                   | Default  | Notes                                                                                                            |
| ----------------- | ------------------------ | -------- | ---------------------------------------------------------------------------------------------------------------- |
| Show images       | On, Off                  | On       | Hide all [image previews](images.md#image-previews) without losing individual choices                            |
| Transcript images | On, Off                  | On       | Messages and tool results                                                                                        |
| Composer images   | On, Off                  | On       | Draft thumbnails and Markdown preview                                                                            |
| File images       | On, Off                  | On       | Side panel, Markdown files and `@` picker                                                                        |
| Extension images  | On, Off                  | On       | Image and Markdown nodes in extension views                                                                      |
| Remote images     | On click, Automatic, Off | On click | Automatic contacts the image host when a preview renders, including in incoming replies. Off shows text instead. |

### Appearance

| Setting               | Values                             | Default   | Notes                                                                                                                               |
| --------------------- | ---------------------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Theme                 | built-in and personal palettes     | Midnight  | Also F6 / `/theme`                                                                                                                  |
| Git status            | Accent, Muted, Plain, Off          | Accent    | Branch and [Git counts](sessions.md#saved-sessions) on the composer border. Plain uses the normal text colour.                      |
| Git diff              | Off, Colour, Accent, Muted, Plain  | Off       | Tracked lines added and removed since `HEAD`, e.g. `+296 -89`. Colour uses the theme’s addition and deletion colours.               |
| Activity              | Compact, Expanded                  | Compact   | Compact folds diffs and saved check output. Commands, reads and skills remain. Click Diagnostics for the [per-file report](lsp.md). |
| Scroll                | On, Off, Navigator                 | On        | Off hides the transcript scrollbar without disabling scrolling. Navigator marks your prompts.                                       |
| Status badges         | Solid, Padded, Soft, Quiet         | Solid     | Preview the style on the selected value. Applies to [inline statuses](components.md#inline-directives) in all replies.              |
| Inline diff           | 6, 12, 24 lines, Full              | 12 lines  | Lines per edit, lines of command output shown from the end, and lines of your own message shown before it folds                     |
| Widget width          | 42, 60, 72, 90 cols                | 60 cols   | Preferred width of the terminal column for [pinned widgets](widgets.md#pinned-widgets) and the live trace.                          |
| Reduce motion         | Off, On                            | Off       | Skip animations without changing the saved Splash or Title spinner choices.                                                         |
| Splash                | On, No animation, Off              | On        | The svarness sign and start-up facts in an empty conversation; while On, the mouse over the sign pushes its characters aside        |
| Desktop notifications | Unfocused, Always, Off             | Unfocused | Desktop alerts when a reply finishes or a question needs your input                                                                 |
| Tab title             | On, Off                            | On        | Terminal tab title: state, session name, project (see below)                                                                        |
| Title spinner         | ◔ ◑ ◕, ⠋ ⠙ ⠹, / - \\, No animation | ◔ ◑ ◕     | The tab title's glyph while working                                                                                                 |
| Spinner speed         | 250ms, 500ms, 1s                   | 1s        | Time per spinner frame                                                                                                              |

Reduce motion makes settings sections, inline help, file previews and
transcript rows open and close immediately. It keeps the splash still
and shows `●` while working. Off restores the individual choices.

Desktop notifications use
[your terminal](../apps/terminal/src/desktop-notifications.ts) without
sending prompt or reply text. Unfocused sends alerts only after the
terminal reports losing focus. Choose Always if your terminal does not
report focus changes. Your terminal and desktop must allow
notifications.

The tab title is `<glyph> <session name> - <project>`. The glyph is
the spinner while the model or a command runs, `◉` while an `ask_user`
question or another question waits for you, and `○` when idle
([packages/presentation/src/tab-title.ts](../packages/presentation/src/tab-title.ts)).
The terminal sets it with OSC 0
([apps/terminal/src/tab-title.svelte.ts](../apps/terminal/src/tab-title.svelte.ts))
and clears it on exit or when turned off. An
[interactive view](extension-ui.md#interactive-views) can temporarily
replace the session name in the tab. Keeping a view open does not spin
the glyph while the model is idle.

Sign-in and credentials: see providers; sandbox keys: see sandboxes.
Built-in themes are defined in
[theme/palettes.ts](../packages/presentation/src/theme/palettes.ts);
`/theme` or F6 lists them: the app takes each theme as you move to it,
Enter or a click keeps it and Esc goes back to the one before. The
choice is saved. The splash's icon is lit in the theme's colours (Neon
Afterglow's are the icon's own); on a light theme its glow is the
colour soaked into what is round it, since light does not show there.
A scroll box's bar shares the palette: the thumb is `muted` and the
track the colour of the box it scrolls, instead of OpenTUI's greys
([packages/app/src/scroll-bar.ts](../packages/app/src/scroll-bar.ts)).
The next-prompt suggestion is also `/suggest on` and `/suggest off`.

If the terminal reports its background colour, svarness uses OSC 11 to
match it to the active theme, including previews, and restores the
original colour on exit. This also colours the padding in terminals
that paint it with the background
([terminal-background.svelte.ts](../apps/terminal/src/terminal-background.svelte.ts)).

All [built-in themes](../packages/presentation/src/theme/palettes.ts)
italicise keywords and comments and show function names in bold. The
terminal emulator controls its own font and ligatures.

### Extensions

F2 → Extensions groups each extension's switch with its settings.
Enter opens a [settings group](extension-ui.md#live-settings-groups),
Esc goes back. For sandbox choices and image probe results, see
[Sandboxes](sandboxes.md#settings).

In a live session, F2 → Extensions lists
[extension files](installing-extensions.md#turn-extensions-on-or-off)
and
[installed package entries](installing-extensions.md#install-an-npm-extension).
All default to On. Left / Right changes a switch. A `*` means the
change is saved but pending: run `/reload` or restart. Off skips
startup, including the extension's commands and tools. `/extensions`
shows both the current and pending states.

Source:
[switches](../packages/app/src/settings/extension/settings.svelte.ts),
[rows](../packages/app/src/settings/rows.ts) and
[startup](../apps/terminal/src/extensions/index.ts).

### Personal themes

Ask the harness to make a
[theme extension](extension-ui.md#register-a-theme), then run
`/reload` in the terminal and choose its name in `/theme`. If the
saved theme is unavailable, the terminal displays `Midnight`.
