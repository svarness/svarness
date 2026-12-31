---
title: Extension API
description:
  Register tools and hooks, save state and secrets, share data between
  extensions and publish an npm package.
---

# Extension API

Start with [your first extension](custom-extensions.md) for a file you
can run. For the exact signatures in your installed CLI, ask the agent
to read `harness-api` with `svarness_docs`. It returns the
[public API](../packages/domain/src/harness-api/index.ts) and the
types it references without downloading a package or checking out the
source.

- [Commands and terminal UI](extension-ui.md): add slash commands, F2
  settings, forms, views, keyboard shortcuts, attachments or themes.
- [Sessions and agents](extension-sessions.md): read history, call
  tools,
  [run background tasks](extension-sessions.md#run-a-background-command),
  start child conversations or work in another workspace.
- [Install and manage extensions](installing-extensions.md): load
  files, change versions and diagnose startup errors.

## Set up and unload an extension

Default-export a function that receives `api`. The
[loader](../packages/app/src/extensions/load.ts) waits for async
setup. `api.cwd` is the workspace folder and `api.config_dir` is the
active svarness configuration folder. Register commands, tools and
hooks during setup.

- Use `api.on('ready', handler)` for work that needs the terminal. The
  handler receives `ctx` once after setup and mounting, not during
  edit checks.
- Use `api.on('dispose', cleanup)` to release resources on unload,
  after an edit check or if setup fails. Cleanup runs even when
  another cleanup throws. Unload does not wait for promises.

## Transform messages

`api.on('message_transform', handler)` runs synchronously on each
assistant text chunk, before display and storage. Return
`{ assistant: text }` to replace that chunk, `{ assistant: '' }` to
suppress it, or nothing to pass it through. Handlers run in
registration order. Each sees the previous handler's result. Tool
calls, thinking and activity markers are not text chunks.

`user` is the text of the user message for this reply. Return
`{ user: text }` to replace it when the request completes. Later
chunks see the proposed replacement. You can return both fields
together. The hook cannot edit earlier messages.

If the originating message has an
[attachment](extension-ui.md#send-an-attachment) with a `model_text`
override, the handler receives that value separately from `user`. A
later steering message does not inherit it.

Use `stream` as a `WeakMap` key to
[buffer split text](extension-examples.md#split-a-question-and-answer).
Each model request gets a new key, including retries and requests
after tools. A successful request ends with `final: true` and an empty
`assistant` chunk. Return any remaining text then. Stopped or
discarded requests don't flush. Steering starts a new user and
assistant pair.

## Handle tools and results

- `api.on('tool_call', handler)` runs before a tool, including a
  built-in. The first handler to return `{ block: true, reason }`
  stops the call.
- Each tool handler gets a fresh copy of `input`. Use `ctx.call_token`
  as a `WeakMap` key to match a call to its result. The frozen token
  is unique to that invocation, even for identical concurrent calls.
- `api.on('tool_result', handler)` receives the call's `name` and
  `input` plus `text` and `is_error`. Return `{ text }` to replace the
  result for the model. Each handler sees the previous one's text.
- `api.on('files_changed', handler)` runs after a turn applies file
  edits. Its first argument is `{ files }`, the changed paths. Return
  Markdown to append to the reply, or nothing. Shell commands don't
  report changed paths.
- Return `api.helpers.change_report({ summary, details, warnings })`
  for a [foldable report](../packages/core/src/change/report.ts).
  Compact activity shows the summary. Expand it to see optional detail
  text and a warning box for each string in `warnings`. All three
  fields are literal text, not Markdown. The helper returns a string
  that stays in history and model replay.
- `api.helpers.text(value)` returns a string or `''` for a non-string.
  `api.helpers.redact(text)` masks likely secrets.
  `await api.helpers.destructive(command, cwd)` gives a reason the
  command may destroy work Git can't restore, or `undefined`.

### Register a tool

- `api.register_tool(tool)` takes a `name`, `description`, JSON Schema
  `parameters` and an async `run(args, signal, call_id)`. Set
  `checked: true` to have the
  [host](../packages/model/src/tools/checked.ts) validate each call
  against `parameters` before `run`, with the same coercion as
  built-in tools; a call that does not match gets an error result and
  `run` is not called. Type the tool as
  `ExtensionCheckedTool<typeof parameters>`, with `parameters` written
  `as const`, and `run` receives typed arguments. Without `checked`,
  check the arguments yourself. Return `{ text }` for the model,
  optionally with `is_error`, base64 `images` or
  [`shown` text](../packages/core/src/extra-tools.ts) for the reply.
  Return `data` beside the text for a JSON result a script receives as
  a value; declare its JSON Schema as `outputSchema` and the host
  drops data that does not match, with the text naming the drop
  ([packages/model/src/tools/extra.ts](../packages/model/src/tools/extra.ts)).
  [Codemode](../packages/model/src/tools/extra.ts) can expose the tool
  to scripts too (`codemode: 'also'`) or only to scripts
  (`codemode: 'only'`). The default script path is
  `tools.extensions.<name>`. Set `script_path: 'issues.find'` to use
  `tools.issues.find` instead. Missing or conflicting paths use the
  default. `ALL_TOOLS` lists the callable paths without the `tools.`
  prefix. Hooks and traces use the registered name. Set
  `inherit: false` to keep the tool out of child conversations in the
  same checkout.
- Set `expandable: true` on the tool to show a direct call’s result in
  an [expandable row](../packages/core/src/reply/telemetry.ts). The
  row masks and clips the text after result hooks. Set `label` for a
  short name on the row and in
  [tool reports](../packages/store/src/observability/queries.ts). Both
  options are independent of `shown`. The model, hooks and telemetry
  still use `name`. Tool totals use the name if labels conflict or
  vary in the selected range.
- `api.interactive` is false in print mode, including piped input. A
  tool source can return `[]` when it needs a live terminal.
- Inside `run`, `api.ui(signal)` gives the tool the same prompts as
  `ctx.ui`, tied to the call's cancellation signal. Get the
  [session](extension-sessions.md#use-the-current-session) separately
  with `api.session(signal)`.

### Update tools when project trust changes

`api.trusted()` is true only for a trusted workspace.
`api.request_trust(why)` requests a decision, not a grant. Read the
initial state and use `api.on('project_trust', handler)` for later
changes. The handler receives a boolean. Revoking trust does not
unload a running file; use `/reload` for that.

`api.register_tools(tools)` replaces the list set by `register_tool`
and `register_tools`, even after setup. Pass `[]` to withdraw that
list. A name clash rejects the whole update.

For tools that vary by turn, call
`api.register_tool_source(names, read)` during setup. It reserves the
names even when `read()` returns `[]`. Return a synchronous list of
tools using only those names, each at most once. If `read()` fails or
breaks these conditions, the
[registry](../packages/app/src/extensions/registered/tools.ts) skips
that source for this read and reports the error. `register_tools` does
not replace sources.

Each turn takes a snapshot, so recheck trust in `run` for actions that
depend on it.

## Save extension state

Use [`ctx.storage`](../packages/app/src/extensions/storage.ts) for
nonsecret JSON values. Calls are synchronous. `set(key, value)` saves
a copy, `get(key)` returns a fresh copy or `undefined` for a missing
key, and `delete(key)` removes it. A stored `null` stays `null`.

Keys belong to the loose file's absolute path or the installed
package's
[entry identity](installing-extensions.md#install-an-npm-extension).
Values persist in `settings.json`, separate from F2 settings. Without
a database, values stay in memory for that host. Calls throw after
`ctx.signal` aborts.

## Store a secret

Use `await ctx.ui.secret(question)` for masked input, not `ui.input`
or a form field. Dismissal returns `undefined`. Storage is separate:
`ctx.secrets` provides async `set(name, value)`, `get(name)` and
`delete(name)`. `api.secrets` is the same store, for reading a key
during setup or outside a handler. A missing name returns `undefined`.
Names and values must be nonblank; values need at least
[8 characters](../packages/local/src/redact/known-values.ts).

[Storage](../packages/app/src/extensions/credentials.ts) is plaintext
in `extension-secrets.json` beside `auth.json`, mode 0600. The API
scopes names to a loose file's absolute path or an installed package's
[entry identity](installing-extensions.md#install-an-npm-extension).
Renaming a file changes its scope. This does not isolate code running
as you. The [log redactor](../packages/app/src/observe.ts) reads
stored values.

## Mask runtime credentials in logs

For credentials held outside `ctx.secrets`, use
`const stop = api.register_redactions(() => [token])`. The
[log redactor](../packages/app/src/observe.ts) calls the reader
synchronously, without arguments, once per snapshot. Return current
values, not file paths. The [same value requirements](#store-a-secret)
apply. The host ignores reader errors without logging them.

Call `stop()` to unregister.
[Unloading](../packages/app/src/extensions/registry.ts) removes the
reader. This masks logs, not what the model receives.

## Read and update a private configuration file

To keep a file outside the project, put it under `api.config_dir`. Use
[extension secrets](#store-a-secret) for credentials, not `auth.json`.

For an existing private configuration format,
`api.helpers.private_file(path)` returns a handle with `path`,
`read()`, `write(text)` and `update(change)`. The
[credential file checks](../packages/model/src/access/auth-file.ts)
set the file to 0600 and directory to 0700 on POSIX. Reading a missing
file creates an empty JSON object. Writes replace the file atomically.
For a read-modify-write, `update` holds the writer lock while the
synchronous callback reads the current text and returns its
replacement. Throw to leave the previous text in place.

For a JSON file directly under `api.config_dir`, declare string fields
to mask in logs. For example,
`api.helpers.private_file(path, { redact: [['accounts', '*', 'token']] })`
selects each account’s token. The
[host](../packages/app/src/extensions/private/redactions.ts) stores
field paths, not secret values, in `.extension-redactions.json`. It
reads the current values even when the extension is disabled or
removed. Keep the declarations with the file when backing up
configuration.

## Send events between extensions

Use `api.events` to exchange JSON values between extensions in the
same runtime. Topics are separate from built-in `api.on` hooks. Each
listener receives its own deep copy.

```ts
// In one extension's setup:
const unsubscribe = api.events.on('build:done', (data) => {
	if (typeof data === 'string') api.notify(data);
});

// In another extension's command:
api.events.emit('build:done', 'Tests passed');
```

The [event bus](../packages/app/src/extensions/event-bus.ts) delivers
only after both extensions finish setup. It does not replay events or
wait for async handlers. Handler errors are reported without stopping
other listeners.

Subscriptions survive `/new` in the same host. They end when you call
`unsubscribe()` or the extension unloads, including on `/reload`.
Failed setup also removes subscriptions.

## Share values between extensions

Call `api.provide(key, value)` during setup. The
[registry](../packages/app/src/extensions/registrations.ts) publishes
values from successful setups and withdraws them on unload.
`api.provided(key)` returns a read-only array of unknown values in
load order. Read it in `ready` or later to include extensions loaded
after yours. Unlike [events](#send-events-between-extensions), values
are not copied and can contain functions.

```ts
// One extension, during setup:
api.provide('notes.source', { name: 'inbox', read: () => ['One'] });

// Another extension, in a command:
for (const source of api.provided('notes.source')) {
	if (
		source &&
		typeof source === 'object' &&
		'read' in source &&
		typeof source.read === 'function'
	) {
		const notes: unknown = source.read();
		if (Array.isArray(notes)) api.notify(notes.length + ' notes');
	}
}
```

The host gives no key special meaning. The consumer checks the shape
and decides how to handle missing or duplicate entries. For example,
[Sandboxes](extension-sessions.md#add-a-sandbox-provider) checks
provider IDs.

## Prepare a child process environment

Use `api.helpers.process_env(options)` to build a fresh environment
for `spawn` or `execFile`. It does not start a process or change
`process.env`. For example, to read the checkout in `api.cwd`:

```ts
import { spawn } from 'node:child_process';

const env = api.helpers.process_env({
	base: 'workspace',
	unset: ['DEBUG'],
	set: { LC_ALL: 'C' },
});
const child = spawn('git', ['status', '--short'], {
	cwd: api.cwd,
	env,
});
```

Choose `inherit` for a copy of the current environment, `empty` to
start with no variables, or `workspace` to remove inherited Git
checkout and index selectors from the copy. The
[environment builder](../packages/domain/src/rules/paths.ts) preserves
other variables, including credentials and prompt settings. It removes
the exact names in `unset`, then applies `set`. For example, an
explicit `GIT_INDEX_FILE` in `set` selects your temporary index.

## Editor types outside a project

If your editor can't find `svarness` in a
[personal extension](installing-extensions.md#load-an-extension-automatically),
add a `tsconfig.json` beside the file. For a global npm install, run
`npm root -g` and replace `/path/to/node_modules` below with its
output.

```json
{
	"compilerOptions": {
		"module": "NodeNext",
		"paths": {
			"svarness": [
				"/path/to/node_modules/svarness/dist/extension.d.ts"
			]
		}
	}
}
```

Go to Definition on `HarnessApi` in
[the command example](custom-extensions.md#add-a-command) to check the
mapping. It points TypeScript at the
[CLI declarations](../apps/terminal/package.json) without changing how
Node loads the extension.

## Publish an npm extension

Ship JavaScript. For TypeScript, use `import type` from `svarness` and
compile before publishing. Each entry must default-export a setup
function. In your package's `package.json`, list its entry files:

```json
{
	"name": "@example/review",
	"version": "1.0.0",
	"type": "module",
	"keywords": ["svarness-extension"],
	"files": ["dist"],
	"svarness": {
		"displayName": "Review",
		"extensions": ["./dist/index.js"]
	}
}
```

The [loader](../packages/app/src/extensions/package/store.ts) reads
`svarness.extensions`, not `main` or the optional keyword. Use one or
more distinct `.js`, `.mjs` or `.cjs` files inside the package. Test
with `svarness -e ./dist/index.js` and check `npm pack --dry-run`
includes every entry and its imports before publishing to npm.

Add the `svarness-extension` keyword for discovery in the
[extension catalogue](https://svarness.com/extensions). The catalogue
checks npm hourly. Link to your packages with
`https://svarness.com/extensions?name=YOUR_NPM_USERNAME`.

Use `svarness.displayName` for a short name in F2 and the catalogue.
The install command still uses the npm package name. Optional
`svarness.image` and `svarness.video` fields take HTTPS preview URLs.
With both, the image is the video poster.

To install another extension alongside yours, list npm specs in
`svarness.companions`, for example `["npm:@example/screen"]`. Each
package loads independently. Use `api.provided` to discover what is
available, including when a companion is disabled or unavailable.

## Ship skills with an extension

Call `api.register_skills` during setup, once per directory:

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_skills('./skills');
}
```

The [path](../packages/app/src/extensions/registrations.ts) can be
absolute or relative to the extension entry file. For `dist/index.js`
above, include `dist/skills/review/SKILL.md` in the package. For a
loose `review/index.ts`, put it in `review/skills/review/SKILL.md`.

The [registry](../packages/app/src/extensions/registry.ts) adds the
directory only when the enabled extension loads successfully. Run
`/reload` after changing the registration, then check `/skills`. See
[Skills](skills.md) for the file format and discovery rules.

## Migrate an extension

Type-check against the target CLI's
[public types](#editor-types-outside-a-project). Update code that
expects the host to start a feature provider:

- Register commands, settings and tools directly in setup. For tools
  that depend on the current session, use a
  [tool source](#update-tools-when-project-trust-changes).
- To use another extension's tools, replace agent, peer and workflow
  session clients with
  [`session.call_tool`](extension-sessions.md#call-an-extension-tool).
  For direct integration, agree on a key and validate the value as
  [shown here](#share-values-between-extensions).
- To run your own team, create
  [child conversations](extension-sessions.md#child-conversations).
  Use a [workspace adapter](extension-sessions.md#workspace-adapters)
  for remote tools. Register
  [mentions and notices](extension-sessions.md#mentions-and-notices)
  separately.
- Register replay tools with `api.register_tool`. Parse save arguments
  in your command and select the turn with `session.turns()`. See
  [turns and replay](extension-sessions.md#turns-and-replay).
- For grouped F2 fields, call `api.register_settings_group` directly.
  For a foldable diagnostics report, pass a summary and warnings to
  [`api.helpers.change_report`](#handle-tools-and-results).
