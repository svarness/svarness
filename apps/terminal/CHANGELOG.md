# svarness

## 0.30.0

### Minor Changes

- 629f513: Add `--max-cost <usd>` to cap cumulative session spend,
  stopping cleanly once the limit is reached and reporting `cost_usd`
  in `--mode json` output.
- f474194: Replace runtime Svelte template compilation in
  `create_view` with validated JSON view trees. `create_view` now
  takes `name` and `script`, and `ViewRecord` carries only `name`,
  `data` and optional `error` (removing `template` and the on-disk
  compiled view cache).
- 6cffe94: Add `solution.patch` and `solution.reply.txt` oracle
  verification to `svarness eval verify` (exiting non-zero if a case
  passes at start or fails its oracle), report `pass@k` and `pass^k`
  in `svarness eval run`, and include `fixture/` and `checks/` files
  in `suite_hash`.
- abc9068: Remove `api.helpers.destructive` from `HarnessApi`.
  Extensions that want to confirm or block risky shell commands can
  match patterns directly in `api.on('tool_call')`.
- ffa8c48: Remove legacy transcript, delivery, settings and mailbox
  compatibility shims (`diagnostics-report`, pre-`MessageDisplay`
  team/peer message parsing, `legacy_marker_text`, `codex_speed`/`!`
  settings fallbacks, and `include_legacy` on
  `ConversationScope.mail_history.load`).
- ab7500b: Store settings in `settings.json`, durable chat history in
  `history.db`, and high-churn observability, usage and context data
  in `observability.db` instead of a single `state.db`. Existing
  pre-v1 databases rotate safely to `.old`, and the legacy
  `session.legacy()` extension API has been removed.

  To migrate existing data from `state.db` (or `state.db.old`) after
  launching the updated CLI once to initialise the new files, save and
  run this one-off script with Node 26 (`node migrate-state-db.mjs`):

  ```js
  import {
  	existsSync,
  	mkdirSync,
  	readFileSync,
  	writeFileSync,
  } from 'node:fs';
  import { homedir } from 'node:os';
  import { dirname, join } from 'node:path';
  import { DatabaseSync } from 'node:sqlite';

  const stateDir = join(
  	process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'),
  	'svarness',
  );
  const configDir = join(
  	process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
  	'svarness',
  );
  const oldPath =
  	process.argv[2] ||
  	(existsSync(join(stateDir, 'state.db'))
  		? join(stateDir, 'state.db')
  		: join(stateDir, 'state.db.old'));

  const hasTable = (db, schema, name) =>
  	Boolean(
  		db
  			.prepare(
  				`SELECT 1 FROM ${schema}.sqlite_master WHERE type='table' AND name=?`,
  			)
  			.get(name),
  	);

  const copyTable = (db, table) => {
  	if (!hasTable(db, 'old', table)) return 0;
  	const cols = db
  		.prepare(`PRAGMA main.table_info(${table})`)
  		.all()
  		.map((c) => c.name);
  	const oldCols = new Set(
  		db
  			.prepare(`PRAGMA old.table_info(${table})`)
  			.all()
  			.map((c) => c.name),
  	);
  	const shared = cols.filter((c) => oldCols.has(c)).join(', ');
  	return db
  		.prepare(
  			`INSERT OR IGNORE INTO main.${table} (${shared}) SELECT ${shared} FROM old.${table}`,
  		)
  		.run().changes;
  };

  const oldDb = new DatabaseSync(oldPath, { readOnly: true });
  if (hasTable(oldDb, 'main', 'settings')) {
  	const file = join(configDir, 'settings.json');
  	const current = existsSync(file)
  		? JSON.parse(readFileSync(file, 'utf8'))
  		: {};
  	for (const { key, value } of oldDb
  		.prepare('SELECT key, value FROM settings')
  		.all())
  		current[key] ??= value;
  	mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  	writeFileSync(file, `${JSON.stringify(current, null, '\t')}\n`, {
  		mode: 0o600,
  	});
  }
  oldDb.close();

  const hist = new DatabaseSync(join(stateDir, 'history.db'));
  hist.exec(
  	`ATTACH DATABASE '${oldPath.replaceAll("'", "''")}' AS old`,
  );
  hist.exec('BEGIN IMMEDIATE');
  for (const t of [
  	'sessions',
  	'turns',
  	'messages',
  	'team_mail',
  	'composer_library',
  ])
  	console.log('history', t, copyTable(hist, t));
  hist.exec('COMMIT');
  hist.close();

  const obs = new DatabaseSync(join(stateDir, 'observability.db'));
  obs.exec(
  	`ATTACH DATABASE '${oldPath.replaceAll("'", "''")}' AS old`,
  );
  obs.exec('BEGIN IMMEDIATE');
  for (const t of [
  	'context_sources',
  	'context_chunks',
  	'events',
  	'eval_runs',
  	'message_deliveries',
  ])
  	console.log('observability', t, copyTable(obs, t));
  if (hasTable(obs, 'old', 'side_requests')) {
  	const n = obs
  		.prepare(
  			`INSERT OR IGNORE INTO main.events
  				(workspace, session_id, turn_id, turn_ordinal, sequence, ts, type, provider, model,
  				 payload_json, tool_name, is_error, error_text, duration_ms,
  				 input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
  			SELECT workspace, session_id, 'side:legacy:' || id, 0, 0, ended_at, 'side_request', provider, model,
  				 json_object('kind', kind, 'stop_reason', stop_reason), kind,
  				 CASE WHEN error IS NOT NULL THEN 1 ELSE 0 END, error, max(0, ended_at - started_at),
  				 input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd
  			FROM old.side_requests`,
  		)
  		.run().changes;
  	console.log('observability side_requests -> events', n);
  }
  obs.exec('COMMIT');
  obs.close();
  ```

- 5dbb489: Pin File preview or Diff Review beside chat with Ctrl+P, or
  unpin it to float over chat. Set their shared width in F2 →
  Appearance → Panel width without resizing pinned widgets or the live
  trace.

### Patch Changes

- c9fff05: Speed up repeat CLI launches with Node's built-in compile
  cache. The first launch can take longer while Node fills the cache.
- 19fdf1a: The observability dashboard's Tools page shows Code Mode
  scripts that succeeded despite failed calls, queue and worker
  startup times, worker reuse and bytes processed and returned.
- 100c5d1: Collapse configurable extensions into one row under F2 →
  Extensions showing `On ›` and opening their settings page with an
  `Enabled` switch at the top. Muted `Off` states and `package.json`
  descriptions replace raw file paths in extension hints.
- a7ceeb3: Find Live and Desktop setup, Codemode examples and session
  cost limits in the offline guides. Correct extension API examples
  and open source links on GitHub instead of resolving them in your
  workspace.
- 3227da3: Open long conversations faster by rendering recent turns
  first and showing older turns as you scroll up.
- eb6ec50: Review diff now appears as a clickable badge with a blank
  line above it to separate it from the reply. It highlights on hover
  and shows a hand pointer in terminals that support it.
- e69afb6: Keep long code blocks responsive while replies stream by
  reusing text and highlighting that haven't changed.

## 0.29.0

### Minor Changes

- 81b0b49: Open Evals in the Observability dashboard to compare saved
  runs, see pass rates and cost per pass, and follow a failed check to
  its session trace when available. Reading reports makes no model
  calls.

### Patch Changes

- 2db5798: Help the agent find extension tools by their registered
  Code Mode paths. Describe shell commands only when the session can
  run them.
- a590d9f: Clarify that watching a file starts a live widget in the
  reply and pinning keeps it visible beside the conversation.
- bedcd93: Desktop alerts show elapsed time and how many files
  changed. In F2, use Show in notifications to include project and
  session names or preview the reply or question.
- 1e34f13: OAuth callbacks now direct users back to the app that
  started sign-in. Existing CLI logins continue using the same
  provider registrations.
- 26b9fe7: Make installation instructions easier to find with
  consistent badges, links and Install headings in the package
  READMEs.
- a996a2e: Guide the agent to search earlier conversations when a
  request depends on past work, rather than before routine fixes and
  explanations.
- 3a7f5f4: Distinguish same-named saved agents by session ID in
  history, usage and the agents panel. When several saved agents match
  `/agents name`, let the user choose which to resume.
- 53f5dea: Clarify when an extension needs a CLI restart rather than
  `/reload`.
- 944fefc: Show completed requests from the running turn alongside
  saved totals in `/usage`, session usage widgets and the usage
  directive.
- c9be413: Count each saved agent and its workers once in session
  usage. Show each agent’s own usage alongside its delegation path.
- aacfd19: Find session, sign-out and sandbox instructions by task in
  offline search. Shorter guides clarify agent messaging, room
  recovery, replay checks and operational limits.
- 8ba11fc: Keep session and workspace usage visible in replies after
  the turn ends.
- 2d477a1: Show a hand pointer over file and web links in the
  transcript on terminals that support it.

## 0.28.0

### Minor Changes

- 886d1df: Let extensions choose which extension tools a child
  conversation inherits.
- a7a1efb: Install missing companion extensions and reuse existing
  installations.
- 84e5512: Let extensions follow the active terminal palette and
  typography.

### Patch Changes

- d44556c: Show thousands separators in Git status and diff counts on
  the composer border.
- ebffac8: Show provider sign-in results with the Svarness logo and
  Neon Afterglow colours. Successful callbacks close the tab after
  three seconds when the browser allows it. Errors stay visible.
- 9a8ed18: Find Live and Desktop in the official extension guides,
  with setup instructions for voice calls, screen sharing and desktop
  control.
- c035057: Keep tall pinned widgets scrollable above the composer so
  they no longer cover the input or footer.

## 0.27.0

### Minor Changes

- 4a1e071: Extensions can pass `model_text` when sending an attachment
  to keep request instructions separate from the message shown in chat
  and saved in history.
- 6fd9da2: Extensions can use `message_transform` to change streamed
  replies and their originating user text before display and history
  storage.

### Patch Changes

- ddc50ba: Update the bundled Talk guide to explain the recording
  countdown and how to send a voice note when the terminal doesn't
  report key releases.
- fa247a3: Show Astra's transcript in place of a native voice note and
  keep the answer separate. Update the bundled Talk guide. Native
  transcription requires a CLI with `message_transform` and attachment
  `model_text`.

## 0.26.0

### Minor Changes

- 129927b: Replace `ctx.audio.send()` with
  `ctx.attachments.send(text, part)` for one-turn Responses API
  attachments. Extensions now supply the message text and provider
  content part. Update Talk alongside the CLI to keep sending native
  voice notes.

### Patch Changes

- 88a9759: Attach more than four images per message and files larger
  than 5 MiB in the chat and extension composers.
- edb0dfa: Count steering messages toward automatic compaction while
  keeping the attachment on its original message.
- e5e2f30: Estimate direct DeepSeek Flash and V4 Pro usage at peak or
  off-peak rates based on when the request starts.
- 569637c: Show the supported thinking level in settings and the
  dashboard without changing the saved preference. Count manual Claude
  thinking within the reply limit on Anthropic and Bedrock.
- 33fba01: Add Gemini Helium and Claude Opus 5.6 to the Google and
  Anthropic model pickers with their supported thinking levels.
- afa8e4a: Stop applying the 5 MiB image size limit to native voice
  notes.
- 0a12250: When resuming a chat, name omitted images and renumber the
  remaining images so the model sees the right references.
- 1a4d313: Apply image settings to extension images, allow text-only
  follow-ups after earlier images and keep attachments on their
  original message through compaction.
- cf46931: Keep image numbers distinct when joining queued messages.
  Rewind now names omitted images instead of pointing to the wrong
  attachment.
- 32ff093: Let views and standalone Code Mode scripts follow file
  paging instructions and request a directory listing limit.

## 0.25.0

### Minor Changes

- 693bc33: Run commands in the background from chat, Code Mode and
  extensions. Use `/tasks` to move a running command into the
  background, inspect live output, cancel a task or request a
  follow-up when it finishes.
- 04c0b17: Get desktop notifications when a reply finishes or a
  question needs your input. In F2 → Appearance, choose Unfocused
  (default), Always or Off.

### Patch Changes

- c21988e: Show the Skill loaded receipt and update `/skills` when
  Codemode reads a listed skill, including in a batch.
- 48ae466: Give the model short usage hints for slash commands so it
  can suggest how to branch a chat, focus a summary or request a usage
  report.
- 4e089a8: Help the model distinguish reusable draft text from skills
  and automation, and show it where to save project and personal
  snippets. The bundled guide is easier to find when searching for
  reusable text.
- 668900a: Keep file paths and other named arguments available to
  tools such as `watch` when an OpenAI-compatible provider supports
  strict schemas.
- db5d92c: Fix file reads and edits that failed when strict tool calls
  supplied `null` for omitted optional arguments. Arguments that allow
  `null` keep their value.
- 198b8ca: Clarify which evaluation commands run your project cases
  and which run Svarness's developer benchmarks. The bundled guide now
  shows where to put each kind of case, how to define its checks and
  how to supply expected files or a chat reply as a benchmark’s
  reference answer.
- 006208c: Resume sessions without sending damaged reasoning
  signatures back to the model. Svarness keeps encrypted reasoning
  intact and masks detected secrets in saved summaries, tool arguments
  and results. Sessions saved with the previous signature format keep
  their text and completed tool calls, but their provider signatures
  are not replayed.

## 0.24.0

### Minor Changes

- 06f1082: Added DeepSeek V4.1 Flash 1214 on Fireworks and Claude
  Sonnet 5.6 on Anthropic to the bundled model catalogue.
- ac7b043: Svarness now uses its own model runtime. Direct Anthropic
  access requires an API key. Replace a saved Claude subscription with
  `/login`, or remove it with `/logout anthropic` before setting
  `ANTHROPIC_API_KEY`. Other provider logins are unchanged.

  Amazon Bedrock users need to install
  `@aws-sdk/client-bedrock-runtime` alongside Svarness. Vertex AI
  users who sign in with Application Default Credentials or a service
  account file need `google-auth-library`. Neither SDK is installed by
  default.

- 17cecf6: Type `;` to browse personal and project Markdown snippets
  and press Tab to insert one into your draft.

### Patch Changes

- 64b83d9: Switching to Gemini keeps earlier replies and tool results
  without sending another model’s reasoning as part of its answer.
- f685fec: The bundled MCP guide explains how to connect servers on
  demand and refresh a cached tool list.
- 733551b: Model requests now default to the model’s output limit and
  account for the space already used by the conversation.
- b1d0132: Failed model requests now show the provider, HTTP status
  when available and advice for recognised errors without displaying
  the provider’s raw response.
- 220e3ae: The bundled style guide now points to the rules for folding
  reply items and choosing what the model receives.
- f8fc441: F2 and the bundled settings guide now explain the built-in
  runtime’s request timeouts, retries, reply limits and prompt
  caching. Existing settings and defaults are unchanged.
- 39d219e: Model requests now retry dropped connections before a
  response starts, using the same retry budget as HTTP errors.
- 5380d76: The bundled guides explain which sandbox commits keep their
  IDs, how unfinished edits return, and how to recover overlapping
  local edits.

## 0.23.0

### Minor Changes

- 17eb8d3: Show a timer and the model's own headings on the composer
  while it thinks, not its raw notes. Ctrl+T now shows reasoning as it
  is written.
- 20c2f8c: Use `gather(tool, inputs)` in Code Mode to run independent
  calls and keep each result or error in input order. Scripts call
  tools only through namespaced paths, such as `tools.workspace.read`
  and `tools.shell.run`. Extension tools use `tools.extensions.<name>`
  unless they specify a custom `script_path`. Direct model calls keep
  the registered names.
- 93ad3fd: Codemode scripts can search and read saved tool results
  with `context_search` and `context_get`. Filter the text locally and
  send only the relevant parts to the model.
- c004501: Use `search_tools` and `describe_tool` in Code Mode scripts
  to find tools and inspect their return types. Scripts can work with
  structured results from extensions. Use `store` and `load` to keep
  data between scripts in the same running session. Script errors now
  point to the failing line, and `/usage` reports execution time and
  data volumes.
- bd5ec64: Code Mode now returns structured workspace results. Update
  scripts that parse text: use `.entries` and `.truncated` on
  listings, read each context search hit's `.id`, and check
  `.exit_code` and `.timed_out` before using a command's `.output`. A
  nonzero exit returns data instead of rejecting. Direct calls and
  read-only view scripts still return text.
- dd301ef: Show the exit status and end of large shell results. With
  the context sidecar on, search the retained output without running
  the command again. The terminal keeps its colours.
- 1942f4d: Type `/model` followed by a space to search across your
  signed-in providers in the composer. Use the arrow keys to browse
  and Enter to switch models for this session without changing your
  default.
- a565baf: Show the selected row in settings, pickers, traces, feeds
  and extension views with a highlight and accent text, without a
  second `›`. In lists, `›` and `⌄` now only mark rows that open.
- d2d03fa: Compact the conversation in the middle of a long turn, not
  only after it. If the provider says a request does not fit the
  context window, compact and send it again. A turn that is too long
  keeps its request and latest tool calls. `/compact` can shorten it
  too.
- 0cb01ab: Choose Standard or Fast in F2 → Model → Speed on supported
  Codex, OpenAI API and Anthropic models. Speed saves per provider and
  model. Existing Codex preferences apply only to Codex.
- 4ca8e42: A finished reply shows how long it took. Ctrl+T adds its
  model, requests, tokens and cost.
- 0f5d96e: Glide through the transcript with Page Up, Page Down,
  Ctrl+Home, Ctrl+End and jumps between turns. Reduce motion keeps
  jumps instant.
- b9810e7: Preview images in chat, tool results, the composer, file
  previews and extension views. F2 → Image display controls where
  images appear and when remote images load. Extensions can use an
  `image` view node.
- ce3041f: Choose Navigator under F2 → Appearance → Scroll to preview
  prompts and jump between turns with the mouse or Alt+↑/↓. Alt+J
  returns to your reading position. Choose Off to hide the scrollbar
  without disabling scrolling. On remains the default.
- b3252e8: Give everything that opens in the transcript the same look:
  a plain heading with a `›` or `⌄` marker, and a coloured line beside
  what it opens. Activity rows sit together without a background, so
  your own messages stand out.

  Click the heading or anything under it to fold a row, now including
  thinking, details, and code blocks and tables longer than 20 lines
  or rows. Ctrl+T opens every activity row, then closes them all.
  Clicking a link inside a row only opens the link.

### Patch Changes

- 577a77d: Show the Ctrl+End shortcut in the composer border when you
  scroll up, without covering any lines of the transcript.
- c61cb1e: Keep Code Mode values and large tool outputs available
  across tool rounds in `svarness eval`. Each attempt and strategy
  role starts with its own empty store.
- 75e2529: Failed file edits start expanded. Click the heading or diff
  to hide or show the error and proposed changes together.
- 1a2569a: Keep the prompt cache when you use Send now or watch a
  widget. Both changed text that was already sent, so the conversation
  was read again at full price.
- d5e8f4c: Mask stored keys in the activity log when they appear as
  hex or inside the base64 of a larger text, such as `user:key` or a
  `.env` file.
- 2a0e215: Stop repeating commands, edits and views as notes at the
  end of earlier replies sent to the model, when their tool calls are
  already included. Some models copied the notes and claimed to have
  run commands they had not.
- a347051: Open the observability command palette with Ctrl+K or Cmd+K
  to switch views, change the report range or pause live updates.
  Dashboard navigation respects reduced motion, and screen readers
  announce input and output token counts separately.
- 4979aad: Use `•` as the only separator dot in the terminal. Show
  shortcuts in the turn preview and Diff Review as a bold key and its
  action.
- fcd5a78: `/reload` now runs the edited code of files an extension
  imports, not only its entry file.
- 8b3de42: Keep the file path visible in the personal role editor when
  the terminal is very short.
- c08f495: Improve codemode scripts. A script waits up to 60 seconds
  for a free worker instead of failing when two are running. The model
  sees images returned by the tools a script calls. Extension commands
  can call tools that are only exposed to scripts.
- e572840: Clicking text inside an extension section leaves it open.
  Use the heading to collapse it so Tab skips the hidden controls.
- 226cef9: Clicking another row in F2 while editing a text field now
  ends the edit. Keys used to do nothing until Esc.
- 842146b: In the session trace, `?` now closes help that was opened
  by clicking while searching.
- 0080a51: Add a UI style guide to the bundled docs, covering rows,
  lists, colour, frames and text in the terminal.

## 0.22.0

### Minor Changes

- c8aec76: Extensions can keep an interactive view open alongside
  chat. Press Alt+S to switch focus without losing your draft or your
  place in the view.
- 80eca51: Extensions can copy text to the clipboard from commands and
  interactive views.
- 08dba87: Extensions can add actions to completed assistant replies
  and use the text, structured content and file edits recorded in the
  selected reply.
- e401e8c: Choose Review diff on an assistant reply to browse its
  edits and patches beside chat. Switch files with Tab and return to
  your draft with Alt+S. No extension is needed.
- 2444857: Extensions can highlight code while you type in a view and
  reopen recorded file edits from session history.

### Patch Changes

- 40f3730: Find Git and SQLite Explorer in the official extension list
  and read their guides offline.
- 8d01290: Stop now ends the turn even when an extension's tool call
  or result handler never finishes.

## 0.21.1

### Patch Changes

- 55eef65: Keep large extension results searchable in the context
  sidecar instead of silently cutting them off.
- 7915097: Explain when a reply is cut off because the model reached
  its output limit.
- 17ac528: Link the CLI README to deployment guidance, data flows and
  reproducible security review examples.
- 405f0c9: Point npm package pages, issue trackers and README links to
  the new svarness GitHub organisation.

## 0.21.0

### Minor Changes

- df911b1: Show short package names in F2 and let extension authors
  set a custom display name.

### Patch Changes

- 258faab: Show live thinking and brief tool updates on the composer.
  Press Ctrl+T to review completed reasoning.
- 64ca68c: Stop the thinking timer when reasoning ends, before the
  model finishes preparing a tool call.
- 929737b: Explain when to use frames, rails, dividers and grids in
  the extension UI style guide.
- 43f0836: Explain how to list npm extensions in the catalogue and add
  image or video previews.
- 7af9658: Point agents building extensions to the built-in guide on
  shortcut labels, spacing and typography.
- 093a3f0: Group usage figures and distinguish input and output tokens
  in the terminal and dashboard.
- 82ef41b: Follow a duplicate receipt bug through investigation,
  independent reviews, reusable skills, model comparisons and team
  checks.
- 505bf0f: Give terminal pickers, questions and extension views the
  same rounded corners and title spacing as Settings.
- 5295a08: Reply footers now show the model ID without the provider’s
  routing path.
- 4e3cd7b: Highlight shortcut keys, keep hints together on narrow
  screens and clarify labels, errors and navigation.

## 0.20.0

### Minor Changes

- e981f28: Keep recipients and caret positions when browsing history,
  and collapse large pastes until you need them.
- e700f24: Preview messages, search prompts, quote replies, save
  drafts and snippets, or use your external editor.
- 397bfda: Highlight Markdown as you type, continue lists, close code
  fences and format selected text.
- deb8567: Extensions can show expandable messages in the transcript
  without displaying instructions meant for the model.
- 05b43a4: Extensions can supply headings, previews and expansion
  preferences for inbox messages and child conversations.
- a0b525f: Search offline guides in chat or with `svarness docs` and
  read individual sections by heading.
- 19ad94e: Your messages now render Markdown, including headings,
  dividers, task lists and tables, while keeping directives literal.
- 844afce: Extension composers can restore recipients during history
  navigation and preview files without leaving the picker.

### Patch Changes

- dd33b95: Home and End move to the start and end of the current line
  in the composer.
- f72d3a6: Up skips incoming agent and room messages when recalling
  prompts or editing queued messages.
- 9c729e6: Let extensions handle Ctrl+C without clearing the draft or
  starting the quit countdown.
- b1177e5: Show direct tool failures separately from nested codemode
  failures in the dashboard.
- 2c6d26c: Use the active model override consistently in settings,
  child conversations, extensions and the dashboard.
- cb980c6: Report missing executables when starting evaluation checks
  instead of leaving the run waiting.
- 21620d6: Remove saved tool output when its session expires, without
  affecting other sessions.
- b9c86af: Report failed edits and views accurately, even when a
  filename starts with “Updated” or “Created”.
- 73d6129: Display extension feed text, details, errors and custom
  footers in the terminal.
- c746c74: Find, install and build extensions with separate task
  guides and examples bundled for offline use.
- 008dd83: Show extension notices independently and identify installed
  packages by name in model prompts.
- 5dbe9b1: Tab completes agent and session names where you typed them
  without moving the surrounding text.
- 4587ad5: Show nested agents under their parents in `/history` and
  `/resume`.
- caaa565: Count direct tool calls consistently with /usage and report
  nested codemode calls and failures separately.
- a85c039: Show only available keyboard actions in model settings and
  filtered multiple-choice questions.
- 0d9aa7d: Restore file reads in their original positions alongside
  commands and edits when reopening a session.
- fd2f0dd: Keep discarded messages and their usage out of history
  after rewinding the first turn.
- 72ba8f5: Keep commands, edits and logs consistent, with aligned diff
  counts and intact emoji in narrow terminals.
- 2d36a85: Show the loaded skill name when a file read uses an
  equivalent path.
- eb12625: Show thinking blocks between tool calls in the order they
  arrived, including when resuming a session.
- 18208b5: Fix extension API declaration generation when building
  svarness with TypeScript 7.
- d1a2910: Discover and create project skills in the agent’s worktree
  rather than the original checkout.

## 0.19.0

### Minor Changes

- 3acaabb: Choose a classifier in F2 so extensions can ask structured
  questions without changing your chat model.

### Patch Changes

- 533ea00: Extension section headings show one chevron and toggle
  without selecting text on repeated clicks.

## 0.18.0

### Minor Changes

- 3521c0b: Extension commands can return themed reports with grouped
  rows, expandable sections and command hints.
- d9da199: Extensions can run child conversations, supply workspaces
  and share services. Update extensions using the removed
  feature-specific APIs.
- e7e27ab: Extensions can use `api.helpers.process_env()` to prepare a
  child process environment from an inherited, workspace or empty
  base, then remove variables and apply overrides.
- 1d2fad1: Extension views can hide the frame, highlight selected
  buttons, follow new entries and accept multiline drafts.
- db30faa: Extension views can group controls in expandable sections
  that animate unless Reduce motion is on.
- af7c083: Extensions can open full-screen interactive views with
  `ctx.ui.view()`. Compose layouts, scrollable content, Markdown,
  code, buttons and inputs using the public API without importing a
  terminal renderer.
- fd734ce: Keep personal skills specific to svarness in
  `~/.config/svarness/skills/`. `/skills` distinguishes them from
  skills shared across harnesses.
- 227079e: Extensions can display full-colour views from saved
  templates and JSON without rerunning the original scripts.
- 849168c: Extension views can reuse the composer with their own
  history, completions, file suggestions, image attachments and
  keyboard shortcuts.
- b8364d7: Extensions can read ordered Markdown and generated views
  from session history and child replies.
- 676e27f: Extension views can open prompts over a draft, set a
  temporary tab title and draw individual borders. Idle views no
  longer keep the tab spinner running.

### Patch Changes

- 0a6d810: Scan slash command results with aligned counts, grouped
  tools and skills, and expandable context files.
- d07f4c0: The extension guide explains editor setup, version
  compatibility, upgrades and rollback for independently installed
  extensions.
- 32e88ab: Speed up the dashboard’s Sessions report and its project
  filter.
- 10f4d73: Dragging to copy now avoids duplicate clipboard writes that
  could stop keyboard paste in Ghostty.
- cc95137: Keep repository inspection, demo setup, evals and pull
  requests in the intended checkout when Git variables are inherited.
- 150e114: Live terminal sessions open /login or /model when
  credentials or a model are missing. Press Esc to skip setup.
- c17c939: Click file references such as `AGENTS.md:89` in replies to
  open the source preview with the cited line highlighted.
- 50fbb28: F2 groups related settings and places each extension’s
  controls beside its switch.
- ce34f7e: F2 shows section descriptions and animated inline help with
  highlighted commands, environment variables and paths.
- 5337fcb: Keep the terminal open when an agent disconnects before
  receiving a reply.

## 0.17.0

### Minor Changes

- 36cbf12: Agent extensions can give each agent its own workers with
  separate conversations and saved history.
- 1c9bb8c: Update Workflows before upgrading the host. Capture
  commands now select original argument tokens and receive structured
  results.
- 5790433: Extensions can return foldable change reports with a
  summary, literal details and warnings.
- 89a296b: Messaging providers can take over saved channel history and
  mask new messages without opening the harness database.
- 7cea9db: Update Collaboration before upgrading the host. Messaging
  providers now own channel storage and import earlier history through
  the handoff API.
- 21b01ea: An extension tool with `checked: true` has each call
  validated against its JSON Schema, and `ExtensionCheckedTool` types
  its arguments.
- 0cec076: Choose Standard or Fast for OpenAI Codex in F2 → Model →
  Codex speed. Standard remains the default.
- c1273f6: Extension slash commands can suggest arguments in the
  composer with `get_argument_completions`. Press Tab or Enter to
  insert a suggestion.
- a3f2e48: Extensions read their stored secrets during setup with
  `api.secrets`; a private file always has `update`.
- 8835cf5: Extensions offer values to the host and each other with
  `api.provide` and read them with `api.provided`.
- 38548f8: Breaking TypeScript change: import `HarnessApi` from
  `svarness` for extension setup. Read `harness-api` with
  `svarness_docs` for the new declarations. Existing compiled
  JavaScript extensions are unaffected.
- d89f846: Extensions can update private files atomically and declare
  fields to mask even after removal.
- 67f17c2: Agent providers can map session and peer operations to
  their own tool names and arguments with `register_agents` bindings.
- 4b6f25c: Update Agents and Sandbox for grouped F2 preferences, saved
  values and agent name completion.
- d4e483f: Breaking for extensions: `register_agents`,
  `register_messaging`, the sandbox registrations, `on_dispose` and
  `settings_groups` are removed; use `api.provide`, `api.provided` and
  `api.on('dispose', handler)`.
- 4b3c15a: Agent and sandbox preferences saved under the former
  built-in keys are no longer read; set them again in the extension's
  F2 group.
- b01e6d2: Expose supported replay actions through
  `api.replay.actions` so extensions can use the host’s action list.
- 3d9eb67: Update Workflows before the host. Replay tools now register
  their own names and descriptions using `api.replay.bind`.
- 6f78bbe: Extensions can group searchable F2 fields with live reports
  and react to saved changes without changing existing extension
  setting keys.
- 1dbb264: Extension tools can show expandable results in chat and use
  a short label in chat and tool reports without changing their
  registered name.

### Patch Changes

- e26bf80: Include direct agents in session tool rankings and side
  request breakdowns, matching the usage totals.
- 504544d: Fetch all direct agents’ totals together instead of
  querying each agent separately in `/usage`.
- 245155e: Show the actual command exit code in traces, even when
  output is replaced or truncated.
- 5bc84f6: Keyboard paste now inserts text at the draft cursor after
  you click or select text in the transcript.
- 0e3d149: Clarify which features are built in and how to install or
  create extensions in chat.
- 98ae6a0: Keep dashboard updates working after reloading the page or
  closing another dashboard tab.
- 856d129: Load saved traces and their session details together
  without rebuilding the trace on each refresh.
- 18a0e8c: Recognize documentation titles and descriptions on Windows
  checkouts as well as Unix checkouts.
- 7a1719c: Clarify which case directories trigger project trust checks
  and which file edits replay restores.
- e083955: Reduce memory allocations when summarising many eval runs
  for the same model.
- 284e153: Extensions register unload cleanup with
  `api.on('dispose', handler)`; `ExtensionEvents` names every event's
  handler.
- 5d521bb: Automatic edit checks now recognise extensions that read
  stored secrets during setup.
- bbd49db: Extension helpers add `error_text` and `has_code` for
  reading thrown values.
- bc6816e: Find optional extensions by task and ask svarness to
  install them from chat.
- 77896a4: Click an agent question or message to collapse it or open
  it again. Both start open and respond to Ctrl+T.
- 9b0c60e: Clarify when Resize images applies by showing both pixel
  and encoded size limits in settings.
- 0a410e8: Count sessions separately across workspaces and include
  cache writes when calculating dashboard cache hits.
- e09f89c: Skills saved by `svarness eval` describe how to delegate
  work without assuming specific agent tools are installed.
- dd697ca: Saved diagnostic reports still expand. New replies no
  longer fold ordinary text that resembles a diagnostic heading.
- d40a2ee: Reduce the time spent saving telemetry in long
  conversations and processing streamed replies.
- 519ee53: Keep joined emoji intact when shortening terminal labels,
  queued messages and check output.
- d2d24e0: Tool names no longer control expandable output or display
  labels. Update the MCP extension to keep these features for new
  calls.
- cf37e97: Count turns when they end and keep later checks visible
  without extending the turn duration.
- 2a8cc20: Count Unicode letters once and ignore surrounding
  whitespace when checking the 64-character view title limit.
- 6d2b979: Skip unused breakdowns when widgets, directives and
  extension commands read usage totals.
- 3bb077e: Avoid parsing the same template twice when loading a view
  in the terminal.
- 650a3b7: Skip dashboard chart calculations when inspecting workflow
  failures in long session traces.

## 0.16.0

### Minor Changes

- 08905a4: Agent providers now supply their own peer transport through
  `peers(host)`. The host supplies session identity, queues and
  delivery receipts.
- 0602ec6: Select live sessions, agents and room recipients alongside
  files in the `@` picker. Manage rooms with `/room` or `/room list`
  and see the active room on the composer.
- 172407a: Extensions can register messaging and mention providers.
  Collaboration uses the public API for rooms, replies and shared
  plans.
- 63cfb6e: Share `/room` membership, posts and replies across sessions
  and pick up offline messages on resume.
- 713babd: Let slash commands call registered extension tools by name
  with `ctx.session.call_tool(name, input?)`.
- 5168243: Extensions can use `api.helpers.diagnostics_report` to show
  collapsible language server diagnostics after edits.
- 28d278c: Extensions in the same runtime can exchange JSON values
  with `api.events.on` and `api.events.emit`. Listeners get separate
  copies.
- ec491b0: Extensions can use `api.register_redactions` to mask
  runtime credentials in logs. Large credentials no longer cause
  pattern errors that can reveal other secrets.
- 99e3207: Let extension commands list configured models with
  `ctx.session.models()` without exposing credentials or making a
  model request.
- 28d278c: Extensions can subscribe to `session_start` and
  `session_end` with `api.on` and cancel work when the user changes
  sessions or exits.
- 99e3207: Extension commands can read current session totals with
  `ctx.session.usage()` without making a model request.
- b321bc6: Extensions can register editable text and number settings
  in F2 with `api.register_setting`. Validated edits save per
  extension and take effect without a reload.
- b321bc6: Extensions can save nonsecret JSON with `ctx.storage.get`,
  `ctx.storage.set` and `ctx.storage.delete`. Each entry keeps its own
  values across package updates.
- 9bf659a: Extensions can check `api.interactive` and validate
  questions with `api.helpers.form` before opening a form.
- b47c981: Follow room threads live with `/room history` and show
  updating lists from user extensions.
- eeadd91: Peer messages now wake idle sessions and join running
  replies after the current tool calls.
- 735a7ca: Extensions can publish live F2 toggles and open sign-in
  links. MCP keeps existing server choices and OAuth credentials.
- 42b8029: Extensions can now supply sandbox workspaces for agents,
  image probe results for F2 and per-agent usage.
- b4dfe88: Extensions can list sandbox providers registered by other
  extensions using `api.sandbox_providers()`.
- 3c6fe8a: Extensions can set `selectable: true` on a live feed in
  `ctx.ui.panel` to return the chosen row's ID instead of expanding
  its details.
- fd4e1ea: Track goals, assignments, dependencies and decisions in a
  shared room plan with targeted updates.
- d1d93a1: Extensions can use `api.helpers.private_file` to read and
  write protected configuration files. Talk keeps existing settings
  and keys.
- 33700ee: Reply to specific team messages, read saved mail after
  restarting and track delivery per recipient.
- e69f09b: Tool hooks can match a call to its result using
  `ctx.call_token` as a `WeakMap` key. Each listener still receives
  its own copy of the input.
- a911d99: Extension tools can set `inherit: false` to stay out of
  child conversations.
- 8c6cb0b: The CLI no longer bundles the eight feature extensions.
  Install the extensions you use separately.
- 8a5b3c7: Register workflow commands and tools through the standard
  extension API. Use `api.replay.tool` for host-controlled replay
  execution.

### Patch Changes

- aa62625: Agents can send messages directly. Addressed status updates
  reach their recipients as messages; unaddressed progress stays
  quiet.
- 53060cd: Shell output, trace details and failure reports show ANSI
  colours instead of raw escape codes.
- 5efe755: Fix a database lock error that could lose a reply when two
  sessions saved at once.
- 26c4bd1: Folder extensions use each entry’s path for settings and
  switches. Recheck disabled extensions in F2 after upgrading.
- a5ec58d: Use F2 → Extensions and `/reload` to enable or disable
  model questions like any other extension.
- 75c133e: Drag-to-copy and right-click paste now use OpenTUI’s native
  clipboard instead of external commands. On WSL, copying avoids X11
  writes.
- 257b8c7: Expand a peer message to read its text and highlighted code
  instead of raw JSON.
- 3e15362: Keep stored sandbox keys masked in logs without loading the
  sandbox manager or providers.
- 1ca47bf: Use the extension API to protect existing sandbox keys
  without creating an empty credentials file.
- 07d0b31: Share the list of personal files with sandbox management
  only when Sandbox user files is on.
- 7ecead7: Build and test the Ask User extension independently and
  check it against the public CLI types.
- e34215e: Build, test and pack the Language Servers extension outside
  the svarness workspace.
- 3bb5eb2: Build, test and pack Talk without the workspace dependency
  catalog or root tooling.
- 25f43ab: Separate `/eval` command parsing and model advice from
  session access and case storage.

## 0.15.0

### Minor Changes

- 61e4e49: Show the Git branch and status on the composer's bottom
  border. In F2 → Appearance, style or hide Git status and optionally
  show added and removed line counts.
- cf0d937: Run shell commands even during replies: `!` shares output
  on the next turn, `!!` keeps it local.
- fe14508: Use `/fork` to copy the current conversation through the
  latest reply and switch to the copy. Add a name with
  `/fork alternative-design`. Use `/history` to return to the
  original. Both sessions share files.
- bcab41c: Install, list, update and remove npm extensions for every
  workspace or just one project.
- a3861ae: Local commands inherit credentials unless you hide
  variables in F2. Commands have no default timeout, and background
  jobs can outlive the shell. Codemode can use the session's file and
  shell tools through extension hooks.

  Read large files by line range, read images, apply multiple
  replacements in one edit and keep large edits for undo after
  resuming. Preview, watch and inspect files outside the workspace.
  Login methods come from pi-ai.

- 765cc1b: During a reply, Enter queues a message. Ctrl+Enter or the
  queue’s Send now action sends waiting messages together and asks the
  model to continue the current task with the update.
- a9289b2: Invoke skills with `/skill:name`, discover repository
  skills from subfolders and load skills bundled with extensions.

### Patch Changes

- 78b6f12: Typing after clicking the transcript returns focus to the
  composer without losing the first character.
- 757b6b1: Link to copyable extension examples in the documentation
  without bundling them in the CLI.
- 578f1ed: Add a software factories guide and direct the model to it
  when asked about reusable agent teams.
- 0ca3138: Clarify file reads, shell output limits and when edits can
  be undone after resuming a session.
- ad59956: Animate transcript sections consistently when opening and
  closing them, unless Reduce motion is on.
- dd5e039: Ignore invalid saved MCP sign-ins while continuing to
  redact their tokens from logs.
- 31468c6: Skip malformed tool messages when restoring a conversation
  instead of sending them to the model.
- c36c98b: Explain how to compare models and reviewers on real tasks
  and save reusable project skills.

## 0.14.0

### Minor Changes

- 874b72d: Turn bundled extensions and individual files on or off in
  F2 → Extensions. Run `/reload` to apply pending changes. Extensions
  can add slash commands and settings, ask for a choice or text,
  report on changed files and clean up on unload.
- 379878f: Start a chat with a prompt, or use `-p` to print one reply.
  Accept piped input, JSON output, model and thinking choices and
  in-memory sessions. Use `--resume` to pick a session or paste the
  command shown on exit. `--list-models` shows model IDs and
  `--version` prints the installed version.
- 33f628e: The agent can now look up the running version’s extension
  API directly in `svarness_docs`.
- 6c667fa: Extensions can edit drafts, handle keys, ask multi-step
  questions, store credentials, register sandbox providers and update
  tools. Commands can inspect sessions, manage agents and send
  supported audio recordings.
- 045c5bb: Bundled extensions and user files now share one API for
  commands, tools, panels and lifecycle events.

### Patch Changes

- 0f93238: Fix holding Space in Ghostty so you can dictate again after
  releasing the key.

## 0.13.0

### Minor Changes

- 80eb07c: Show status badges, keyboard shortcuts and clickable
  workspace files inline in terminal replies.
- 5e0bb42: Choose and preview Solid, Padded, Soft or Quiet status
  badges in F2 → Appearance.
- 3f980ec: Answer independent questions in tabs, review your choices
  and submit them together.
- 3343963: Remove `/web` and the browser twin. `/observability` still
  opens the read-only dashboard. For `/web`, run
  `npx svarness@0.12.0`.
- 2077e39: Ask in chat to inspect failures, save a replay, compare
  workflows or remember a winning approach as a project skill.
  `/eval recommend` shows the evidence without running trials.

### Patch Changes

- 1a17dfb: Fix an error when pressing Esc to close a file preview in
  the terminal.
- 2b31e68: Save MCP toggles in the active configuration file and
  remove trusted overrides when trust is revoked.
- cc6fe2e: Fix the last character of the startup text gradient so it
  reaches the theme’s final colour.
- b4cfa4e: Match the terminal background to the active theme and
  restore the original colour on exit in terminals that support
  OSC 11.
- f468bc6: Reject file changes that undo could not read back,
  including oversized UTF-8 text.
- af37463: Remove the extra blank row above a widget and the gap it
  left in the reply when pinned.

## 0.12.0

### Minor Changes

- deb393c: Session traces show nested codemode calls and keep
  concurrent agent runs separate.
- 1a4c8f2: Use `/session` to get the ID another live session can
  message across workspaces.
- 534c963: `/observability` opens a standalone, read-only browser
  dashboard. `/observability tui` opens a pinnable live terminal
  trace.
- 216f9ed: Explore live session traces in the browser with waterfall
  charts, sortable tables and searchable events.
- a23cdeb: Built-in commands can show directives. `/usage` charts
  tokens, tool calls and costs by model.
- 1409679: Choose the width of pinned widgets and the live trace in F2
  → Appearance.

### Patch Changes

- 357fba1: Save the transcript, initial model, usage and pinned
  widgets together so a failure leaves the previous session intact.
- 4d2850e: `/name` now shows or changes the session name immediately,
  even while a reply is running.
- 2ce9d90: Hover over dashboard charts to see daily activity, tool
  timings and elapsed time by turn.
- c1ee89f: Active browser traces update elapsed time every second,
  even between tool calls. Press `p` to pause.
- defb044: Dashboard cards use squircle corners. Hover or focus labels
  to see full names and timestamps.
- c2eff12: Restore the context meter, `/context` breakdown and
  unsummarised tool calls and results when reopening a saved session.
  Tool rounds are stored locally with detected secrets masked.
- dfc3b63: Smooth rapid mouse wheel scrolling in the terminal
  transcript unless Reduce motion is on.

## 0.11.0

### Minor Changes

- a04ab9a: Find and message live sessions across workspaces on the
  same machine under your user account. Session lists and messages
  show the workspace path.
- 9aa8a70: Search workspace files and folders with `@` in the terminal
  and browser twin. Tab opens a folder, Enter inserts a path and
  Ctrl+G previews a file without adding its contents to the prompt.

### Patch Changes

- 0a36630: Add bundled guides for getting started, trying practical
  examples and writing custom extensions.
- 1cc6381: Group directive instructions by colon count. In terminal
  and browser replies, render charts, trees, callouts and details
  missing one opening colon when the closing marker is present.
- 359106d: Use pi-ai directly for model requests without installing
  Pi's coding agent, agent core or terminal UI. Existing logins and
  saved project trust decisions stay in their current files.

## 0.10.0

### Minor Changes

- c15d342: Add Reduce motion to F2 in the terminal and browser. It
  defaults to Off and preserves the saved splash and title spinner
  choices.
- 0a21681: Remove automatic post-edit commands, `/check`, the Check
  command setting, the launch-time check argument and the check
  widget. Existing results remain readable. Add checks to `case.json`
  after `/eval save`.
- b93426d: Preview workspace files in a terminal side panel with
  syntax highlighting and rendered Markdown.

### Patch Changes

- 07111b8: Close cached model connections on quit so Codex sessions no
  longer keep the terminal running.
- 60e4919: Show colours instead of raw ANSI codes in check output in
  the terminal and browser twin.
- 6d34bd2: Show direct MCP calls with expandable results and JSON
  syntax highlighting in the terminal and browser twin.
- 3e3b3de: Match the terminal file preview to the menus, with a
  rounded frame and shortcuts below the file.
- 0768c55: Show long reply times in minutes and hours instead of a
  single count of seconds.
- 2202b11: Save replies before extension reports finish, keep
  interrupted replies on quit and report failed session saves.
- 591d24b: Unfold the `/` menu when it opens in the terminal and
  browser. Filtering, selection and dismissal stay instant. Reduce
  motion skips the animation.
- 7d62d6b: Click a web link or its displayed URL in the terminal to
  open your browser.
- 0dd458c: Open files with spaces correctly from reply links and make
  successful Read rows clickable.

## 0.9.0

### Minor Changes

- 80fad7c: Set context windows per model in F2. Codex GPT-6.3 Astra
  defaults to 872,000 tokens.
- 0173074: Show codemode calls in both transcripts. Click a row or
  press Ctrl+O for the newest output, with syntax highlighting for
  JavaScript and JSON.

### Patch Changes

- d0202fd: Click expanded shell, codemode or foldable check output to
  close it in the terminal and browser. Dragging still selects text.
- 12cb364: Keep tool calls and results across live chat turns until
  compaction. Include them in `/context` and in the model's summary
  request without saving raw tool messages in session history.
- baf81fa: Keep tool calls, results and the context meter across
  `/reload` without saving raw rounds to history.
- 2ca9d81: Keep commands, reads and edits visible in place. Open
  command output and diffs smoothly in the terminal and browser twin.

## 0.8.0

### Minor Changes

- fdd87f4: Group skills, successful commands and diffs under a
  clickable summary in both transcripts. File names, failures and
  checks stay visible. Click Diagnostics to read the per-file report,
  including in saved sessions. Choose Expanded under F2 → Activity to
  keep details inline.
- 02a74a2: Theme extensions can set bold and italic syntax on both
  screens and choose a local font, weight and ligatures in the browser
  twin. Built-in themes italicise keywords and comments and show
  function names in bold using the browser or terminal's own monospace
  font.

### Patch Changes

- 666e686: Show failed check widgets in red. Compact activity keeps
  the verdict, exit code and a short failure tail visible. Click a
  check to read its output, or choose Expanded to see the output
  inline.
- c6fc1a2: Count each checked path once in Diagnostics. When a
  language server cannot start, show one warning listing all affected
  files.
- ca156ca: Keep settings values visible in narrow terminals, login
  instructions on separate lines and pasted keys masked.
- b161c56: Browser pickers never send a filter as chat or clear new
  text while a choice loads.
- 3364161: Long answers stay editable in the terminal and browser
  twin, with the answer limit shown.
- fb44dc3: Save the session’s provider, model and thinking level for
  new sessions from F2 → Model → Save as default.
- 9f6b570: Keep questions and user text visible beside collapsed agent
  results in both transcripts. Click a result's command count to see
  outcomes or the unread peer count to read messages without clearing
  the inbox.
- 3064354: Right-click in the terminal to paste clipboard text at the
  caret without sending the message.
- e570892: Show the same totals in `/usage`, replies and live usage
  widgets without a second lookup for the widget. `/context` shows
  each part’s share of the last request. `/observability` wraps long
  failure text, including paths without spaces.

## 0.7.0

### Minor Changes

- a3f1746: The agent can fix or amend your extensions when asked, and
  a blocked call names the extension file it came from.
- 17756d3: Set where the database is kept in F2 settings; F2 shows the
  file in use and its source.
- fd51deb: Enter during a reply now steers the running turn and
  Ctrl+Enter queues; a new setting swaps them.
- 3086ba9: `svarness eval run` and `compare` measure models on your
  own project's cases, which can start from a git commit.
- 403a0a5: `/eval save` turns the latest turn that changed files into
  an eval case for `svarness eval run`.
- 89a3dea: An agent's finished branch becomes a pull request, or one
  merge question asked like any other question.
- 493c326: Choose how many days and how many observability events to
  keep, in F2 settings. No limit keeps events of any age, until the
  count limit.
- 8c8acf7: User extensions can call `register_theme` to add palettes
  to `/theme` in the terminal and browser twin. `/reload` applies
  extension changes.
- 76e2781: Edits, commands and tool calls now run at once; add your
  own limits with an extension.
- a124cd9: Remember each session’s model and thinking level, with an
  explicit default for new sessions.
- 7dad864: Choose how long to keep sessions and undo data in F2
  settings; /storage shows the database and compacts it.

### Patch Changes

- 1e238bc: Browse agents in a centered `/agents` picker. Live and
  resumed agents show a name badge and a route back to their parent
  session.
- 185c4d7: New example extension, coding-preferences.ts, blocks
  commands and new file text that match rules you edit.
- a3416f0: Ctrl+C no longer quits at once: the first press clears the
  draft and says to press again, and a second within two seconds
  quits.
- f2fcf0e: Views that would draw too many rows are cut with a note,
  and the model is told to make them smaller.
- 1527812: Daytona sandboxes just created or deleted now show
  correctly in spawn checks and /sandbox clean.
- 6491b31: Docker Cloud sandboxes now keep the Sandbox network
  setting: None and Allowed sites are sent as a network policy.
- f70c73a: When an agent in a sandbox fails, the failure notice says
  where its changes went or that the sandbox is kept.
- ded09ab: Panels (settings, pickers, history, agents) float over the
  conversation instead of hiding it, and a click outside one closes it
  like Esc.
- a592bec: The browser twin's header shows the model name, and its key
  hints use the terminal's wording and order.
- 43edcc2: Colour a command's output by language when it prints one
  source file, in the terminal and the browser twin.
- 43fdb8b: Tell the model once what each directly exposed MCP server
  is for, from its description or instructions.
- 41c6b20: Commits svarness makes, including sandbox work brought
  back, are now by your git name and email.
- cfdbee1: The browser page can now run /model, /logout, /history,
  /resume, /theme and /help from its / picker.
- 89b885c: GPT-6.3 Astra can be selected as a model, from the update
  to Pi 1.10.0.
- 9850c50: The observability log now records each turn's check result
  and whether the turn was undone or rewound, and the trace page shows
  them.
- e326b27: The `/codemode` command is gone: codemode is a tool for the
  model, and nothing a user needs to run by hand.
- 43ad7ea: Remove the offline `fake` sandbox provider, which ran
  commands on your machine; a saved `fake` is now ignored and named in
  /sandbox.
- 5c72dda: Model requests through an HTTP proxy, session messaging and
  Daytona commands now use Node's own HTTP, and stale peer sockets are
  cleaned up.
- bc62f9b: The browser twin's command cards now cut the command and
  count output lines like the terminal.
- dff688f: A sandboxed agent gets skill and instruction paths that
  exist in its sandbox; Sandbox user files controls copying your own.
- f061aab: Tell sandbox agents where their tools run and which branch
  receives their changes when stopped.
- bc24c2e: Give a sandbox the repository's git history, so log, blame
  and diff against main work there.
- 0a812c6: Panels over the conversation take the app's background
  inside their rounded border, so their corners are no longer square.
- 79b3aec: Settings sections start folded and open one at a time,
  unfolding row by row, and the panel keeps its height.
- 3c4c2df: The browser twin draws Markdown, diffs, run blocks, widgets
  and the splash with the terminal's components, so both show the same
  thing.
- 2adb2e1: The browser twin draws replies, thinking, code, your
  messages and the queue with the terminal's components, so both show
  the same thing.
- 4ebe7fe: The splash icon is lit in the theme's colours, and its glow
  shows on light themes.
- c4088a0: Moving the mouse over the splash sign pushes its characters
  aside; they spring back.
- a34c3bb: Measure symbols such as ⚠, ▶ and ↗ as one column, as the
  terminal draws them.
- a9d79cc: A message from an agent or the system shows as one row you
  click to read, not a screenful of command markers.
- 3885f1a: The theme list shows each theme as you move to it; Enter
  keeps it and Esc goes back.
- c3a68ca: An undone or rewound turn stays on the day it ran in the
  observability daily turn counts.
- e7f5be6: Reject user extensions that register a tool with a taken
  name. `/extensions` identifies the file and tool, and none of that
  file's tools or hooks are installed.
- 19d15af: Your own message shows fences and inline code as code, as
  you typed the rest, and a long one folds like a diff.
- e3c23d5: The browser page has a / picker that runs commands like
  /check, /tools, /new and /compact.

## 0.6.0

### Minor Changes

- 8da2930: Open an agent's session from history like any other
  session, so you can prompt it and continue, in the terminal and the
  browser twin. Replaces the read-only transcript view that could not
  be left.
- 09154c5: Hide ended agents from the panel and read their saved
  transcripts under the coordinator in history.
- 754c3e1: Manage approvals from F2 in either screen and keep finished
  agent branches for later review.
- 497c59f: Turn off every prompt that pauses a turn from F2 Approvals:
  tool calls, questions, rounds, trust, sandboxes.
- b4cec4c: The composer grows with the draft, up to a third of the
  terminal, and its top border counts the lines out of view
  (`↑ 12 more lines`) beside the status. Past three lines it numbers
  them in a left gutter. The browser twin's composer grows the same
  way and counts the lines on its border.
- abf3d8c: Add settings to block images from being sent to the model
  and to resize them to 2000 by 2000 pixels.
- e46fa4e: Find live sessions in the same workspace and exchange
  questions and replies by session ID.
- 3539eeb: Customize your role across projects from settings or by
  asking the agent, without replacing tool instructions.
- 046e3af: Every model request of a session now sends the session id
  to Pi, which uses it as OpenAI's prompt cache key and the Codex
  session header, so later requests read the start of the prompt from
  the provider's cache. A new Prompt cache setting (F2) sets how long
  the provider keeps it: 5 minutes (default), 1 hour, or Off.
- b7b50aa: Two settings choose how queued messages go out: steering
  messages and Enter-queued messages, each all together or one at a
  time.
- b4ef728: `/reload` builds the app again in the terminal it is in and
  reopens the session you were in, so the database, settings,
  credentials, the guardrails policy and the extensions are opened
  again without the process restarting. It waits for a running turn to
  end and saves the session first. A callout says whether the
  conversation was restored or a new one started. The browser twin
  stops with the old app, and `/web` starts a new one. Code is not
  reloaded, so a new version needs a restart.
- a9bfe89: Settings (F2) gain Request timeout, Request retries, Max
  reply length and HTTP proxy for model requests; each defaults to
  Pi's own.
- 4eb67a6: svarness now runs on Node 26.4+ through npx; Bun is no
  longer needed.
- 76a96d9: Show the svarness icon as a neon pixel-art splash in an
  empty conversation, with a Splash setting.

### Patch Changes

- f9b57d5: Preserve browser drafts in Approvals, refresh project
  policy on open, and find approval settings with F2 search.
- 04f1edf: Show Approvals once in F2 and save Outside writes in Auto
  without a review screen.
- 579fde9: `/observability` opens at the totals and twin links,
  highlights failures, and shows token counts in millions.
- d880d5a: Show token counts of a billion or more with a B suffix.
- 6d11504: Show token counts just under a thousand of a unit as 1.0M
  or 1.0B, not 1000k or 1000M.
- 1692c4c: Choose how many recent tokens a compaction keeps
  unsummarised, in settings.
- 41587c9: The composer's border cuts its title to fit, so a narrow
  terminal keeps the status and `Esc to stop` instead of losing the
  whole title.
- dd13704: Store history and telemetry with Node's built-in SQLite;
  existing databases open unchanged.
- 036c584: Show the full error of each `/observability` failure over
  up to three lines.
- c6c7f55: `/observability` lists failing tools first and cuts long
  tool names in the middle so MCP tools stay distinguishable.
- 1074d29: Wrap /observability failure errors to the terminal width
  and cover colour roles with tests.
- 9813bb1: Distinguish remote sandboxes from local test runs when
  agents choose a workspace.
- 11955c3: Only offer to recover the current session’s sandboxes on
  reload. `/sandbox clean` still lists workspace-wide leftovers.
- 55f6f8b: Group the F2 settings into sections that fold with Enter
  and jump with PageUp and PageDown.
- 7f5c253: A teammate's result shows its written report with its
  commands in one collapsed row, not raw markers.
- 27b1280: The terminal's scroll box bars follow the theme: the thumb
  is the theme's muted colour and the track the colour of the box it
  scrolls, in place of OpenTUI's own greys.
- 5b3f4a3: The browser twin's session trace now highlights a read tool
  call's output by the file's language.
- 7add646: Tool arguments in the browser's session trace use the
  theme's JSON syntax colours.

## 0.5.0

### Minor Changes

- d186b65: Agents' file changes and commands wait in the review panel,
  labelled with the agent's name.
- ae198dd: Agents can run in a sandbox; their changes come back on
  branch agents/<name>.
- d8cd257: The model can start background agents with agent_spawn and
  hear back through a team mailbox.
- 3074293: An agents panel under the composer, in the terminal and the
  browser, opens each agent's conversation live; /agents lists them.
- c3ec8a3: When a worktree agent finishes, review its branch diff and
  merge, keep or discard it; the coordinator is told.
- f6b479b: The model's codemode scripts can call the tools of
  connected MCP servers.
- ee7ccde: Resuming a session lists its agents as ended in the agents
  panel, and opens their saved transcripts read-only.
- 43fe892: In ask mode, MCP tool calls wait for review like shell
  commands, unless the server marks the tool read-only.
- 96e1734: `/mcp enable` and `/mcp disable` save the choice in
  mcp.json, keeping the file's other content and indentation.
- fc67639: MCP servers take Pi's `exposure` and `toolExposure` to
  declare, hide or keep tools for codemode.
- 51dde5b: An MCP tool's image results go to the model as images, not
  as a placeholder line.
- 168fecc: Sign in to remote MCP servers with OAuth, and reconnect,
  enable, disable, log in or out with /mcp.
- cb57f16: MCP servers that offer resources get list_mcp_resources,
  list_mcp_resource_templates and read_mcp_resource tools.
- b1b487a: Connect to MCP servers from the terminal app and use their
  tools; /mcp lists them.
- 7081fcc: Settings (F2) has an MCP servers panel that turns each
  server on or off, and typing filters the rows.
- cd19b9e: Record each tool call's arguments, result and errors, and
  each model request, in the local database.
- 706bf84: Add /observability to show tool and request totals,
  per-tool timings and recent failures in the terminal.
- bf11fe7: Show overview, session and tool views of the observability
  log in the browser twin at #/observability.
- fc1131e: Project trust: asked once per folder, a trusted
  .svarness/mcp.json may add MCP servers; /trust, --approve,
  --no-approve.
- c91976b: Sandbox settings get their own panel in F2, and each listed
  sandbox image is probed for what it has, git and tar required.
- 8f9dc8e: `/sandbox` stores Docker Cloud and Daytona keys, F2 has
  sandbox settings, and leftover sandboxes are offered for deletion at
  start.
- 0f1fad7: Show a session trace in the browser twin: each prompt's
  requests and tool calls on a timeline, with failures.

### Patch Changes

- 9d3fbdc: An agent's spawn result says where it works — this machine,
  a worktree, or a sandbox provider — and why to pick a sandbox.
- 4e8300d: Search of earlier sessions covers agents' sessions and
  names the agent in each hit.
- fd5f613: Each agent has a session of its own, saved when its turn
  ends, with its requests and tool calls logged under it. `/usage` and
  `#/usage` include a session's agents, a line each.
- 3c3607d: A Daytona command that reaches its timeout reports a
  timeout instead of failing the call.
- 619107b: Daytona sandboxes open and list again: a reply's null
  fields read as nothing.
- 6e33dd0: The browser twin's dictation title uses the terminal's
  words, "Listening · Esc cancels", after its volume bar.
- ffa6998: Tell the coordinator when an agent's checkout closes: the
  branch and its diffstat, or that the sandbox was kept and
  `/sandbox clean` retries.
- 9fbc214: Show the model why a read or list call failed (not found,
  directory, refused path, too large), so it can pick the right path.
- a596e34: /sandbox clean skips sandboxes another window's agents use;
  /usage shows each agent's sandbox time.
- c5ffd2a: A sandbox provider with no image of its own, Docker Cloud,
  is not offered until Sandbox images (F2) names one.
- 6d2f4ed: The settings panel scrolls with the selection, so its title
  stays visible in short terminals.
- 830c5ac: Wait for other svarness sessions writing the shared
  database instead of failing with "database is locked".
- fe8f2c9: Show the model why a codemode run or a create_view call
  failed, so it can fix the call.
- b05a181: The terminal and the browser twin take the words they both
  show from one place, so they stay the same.

## 0.4.0

### Minor Changes

- ee98e77: The model can offer a list to choose from (`ask_user`),
  answered in the terminal or the browser twin; Esc dismisses it.
- e6ba98e: Name a session from its first exchange with one short model
  request; turn it off with Name sessions in F2.
- 3f2377d: Coding rules in the guardrails files stop a matching
  command or edit and tell the model why.
- 7fb76c5: Older turns are summarised when the context fills up, or
  with `/compact`, shown as a card in both screens.
- 9357750: Show the session's name at the right of the composer's top
  border, in the terminal and the browser twin.
- 3ef9f89: Show how full the model's context is in the footer, and
  what fills it in /context.
- 26bd574: The guardrails policy lives in files: a shipped default,
  your own and the project's; /guardrails shows it.
- edf931b: The model gets language-server diagnostics, hover,
  definitions, references and symbols, and changed files are checked
  at turn end.
- 99d3591: Mask likely secrets and your stored keys in tool output
  before the model reads it; Mask secrets in F2.
- 4bbc003: Offer the prompt you are most likely to send next as ghost
  text in the composer. It is asked once when a turn settles with
  nothing queued, shown in the composer's placeholder in the terminal
  and over the textarea in the browser twin, and taken with Tab. Tab
  fills the composer and never sends, so Enter still sends as usual.
  It is off by default, because each suggestion is an extra billed
  request; `/suggest on` or F2 turns it on, and `/suggest` alone shows
  which way it is set.
- dc5ea9e: New Shell review level, Review destructive: auto mode
  reviews only commands that may destroy work Git cannot restore.
- aa3ac18: `/name` names a session, and a name is kept by every later
  save instead of being re-derived from the first message.
- e67fbae: The model can search earlier sessions in the workspace, and
  `/resume` opens the session list like `/history`.
- 7dfdf87: Count next-prompt suggestion requests in /usage, listed as
  side requests, apart from each reply's own usage.
- 11c4b5a: The terminal tab and the browser tab show the session name
  and project, with a spinner while working, `◉` while something waits
  for you, and `○` when idle. Tab title, Title spinner and Spinner
  speed are in settings (F2).
- da08205: Dictate into the composer with /talk or by holding Space,
  through Deepgram or any OpenAI-compatible speech endpoint.
- e5ba4da: The browser twin dictates too: hold Space, using the
  terminal's /talk provider and key.
- 82efc3e: Show a running turn's elapsed time in the composer title
  and status line, and how long each reply took.

### Patch Changes

- 7bbf205: Collapse command output to one line in the terminal; click
  it or press Ctrl+O to expand.
- beeb30b: Leave one empty row between the transcript and the composer
  in the terminal.
- 2814033: The published package.json no longer lists the bundled
  @svarness/* workspace packages.
- 24899f9: Picker lists no longer shift sideways when the selection
  moves.
- bb9213a: Add an Off choice to Tool rounds per turn, so unattended
  sessions never pause at the round limit.
- e3e8c01: Steer a running reply with Ctrl+Enter instead of Alt+Enter;
  Enter still queues. Alt+Enter keeps working in the terminal.
- 1481900: Put the caret after the text Tab takes from the next-prompt
  suggestion. It was landing at the start of the composer, so typing
  carried on before the suggestion instead of after it. Both the
  terminal and the browser twin now place it past the text.
- 5c0d317: `/tools` now opens with every built-in tool the model can
  call.
- ab34bc6: The browser twin's composer matches the terminal: status on
  the left of its border, the session name on the right, keys
  underneath; Esc, Shift+Tab and Ctrl+Z work there too.
- 71d1432: On long replies the browser twin's transcript scrolls by
  itself, keeping the input in view with room around it.
- e8e4ae2: The browser twin follows streaming output again, and Page
  Up/Down, Ctrl+Home and Ctrl+End scroll the transcript as in the
  terminal.
- 0020e9a: The browser twin uses the full window width, with pinned
  widgets in a column beside the conversation, as in the terminal.

## 0.3.0

### Minor Changes

- ec2247c: Load AGENTS.md, CLAUDE.md and agent skills into the prompt
  like Pi, with /skills and /context.
- c114a35: Type while the model replies: Enter queues, Alt+Enter
  steers into the turn, safe commands run at once.
- 76ac35e: A long turn pauses at its tool round limit (F2,
  default 100) and asks to continue.

### Patch Changes

- e39cf5c: Bring the offline demo tour up to date with pins, thinking,
  images, guardrails, shell commands and providers.
- 5961a61: Build the /tools help and settings hints from the current
  review rules and defaults.
- ca2153c: Show model names grouped by provider in the /model picker
  and header, with a thinking marker.
- 268234f: Share one resize listener, log process warnings off screen,
  and truncate the header model label.
- accf9d7: Show shell command durations like other durations, as 4.2s
  instead of 4.2 s.
- c6c73a4: Limit a terminal message to four images, like the browser
  twin, and say when extra paths are left as text.
- 3fb263a: The browser twin drops its Steer button: Alt+Enter steers,
  as in the terminal.
- ad6c0fd: Pinned file widgets and diffs now keep indentation,
  truncate long lines, and highlight syntax by file extension.

## 0.2.0

### Minor Changes

- 98587e4: Use any pi-ai provider: /login stores API keys, /model
  picks provider, model and thinking level
- 8ae672a: The model can run shell commands; they follow the edit
  mode, with optional Always review.

### Patch Changes

- b2ae52d: Attach images in the browser twin by drop, paste or upload,
  with thumbnails in the transcript.
- 2c5d3f5: Read files anywhere except a configurable secrets denylist;
  writes outside the workspace always need review.
- 685e55f: Teach the model svarness's own features with bundled docs,
  a capabilities note and a docs tool.
- 8ae672a: edit_file and write_file descriptions now match the Outside
  writes setting.
- d5ff2c6: Pin widgets to a column, strip or browser panel so they
  stay visible while the conversation scrolls.
- b5b2346: Restore attached images when rewinding or branching, so the
  draft can be sent again as is.
- dab326c: Draw shrunk markdown tables as one joined grid with inline
  styling kept in cells.
- f968ec9: File links in replies open, shrunk tables keep their
  borders, and a jump-to-bottom pill appears when scrolled up.
- a100a2d: Fix terminal markdown: shrink wide tables, colour streaming
  code lines, align task list text.
- 34cb182: Show "Waiting for reasoning…" while thinking, keep the
  provider's default reasoning summary, and stop header clicks from
  copying text.
- 67ec0da: Show the model's thinking in a collapsible block with
  elapsed time, in the terminal and browser.
- a9b917f: Request reasoning summaries, render them as markdown, click
  to expand Thinking, and pin widgets from replies.
- 2ca2704: Accept short /watch source names, Tab-complete them and
  their arguments, and draw bar charts without a dark sliver.
- 3cf6d9f: Remove the browser twin Send button and add a Jump to
  bottom pill while the composer stays pinned.

## 0.1.1

### Patch Changes

- 69a5e02: Add image attachments: drag or paste an image path into the
  composer to send it.

## 0.1.0

### Minor Changes

- ef4586c: First release: Svelte coding harness with live components,
  widgets, model-written views, undo and browser twin.
