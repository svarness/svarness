---
title: Sessions and agents in extensions
description:
  Read chat history and usage, run background shell tasks, call
  extension tools, start child conversations and connect remote
  workspaces.
---

# Sessions and agents in extensions

For a
[slash command](extension-ui.md#add-a-command-and-an-f2-setting), use
the [current session](#use-the-current-session) to read messages,
[call a tool](#call-an-extension-tool),
[run a background command](#run-a-background-command) or
[check usage](#read-session-usage). To run your own agents, create
[child conversations](#child-conversations) and choose a
[workspace](#workspace-adapters) for their tools. See the
[extension API](extension-api.md) for setup and tool registration.

## Use the current session

A slash command can read `ctx.session`. In a tool's `run` method or a
`session_start` handler, pass its signal to `api.session(signal)`.
Both return an optional
[session handle](../packages/domain/src/harness-api/session.ts). Check
for `undefined` and get a new handle when the session changes.

`id()` reads the session ID. `identity()` returns the live session's
ID, name and workspace. Use `title()` and `rename(title)` for its
title. `model()` reads the current selection. `history()` returns a
snapshot of masked user and assistant text, without attachments or
hidden thinking. Pass `{ structured: true }` for
[rich replies](extension-ui.md#rich-replies). Pass `{ changes: true }`
to include the recorded file edits available to
[reply actions](extension-ui.md#side-views-and-reply-actions).

`await ctx.session.models()` returns a read-only snapshot of chat
models from
[configured providers](../packages/model/src/access/index.ts). Each
has `provider`, `id`, `name`, supported `thinking` levels and, when
known, `context_window` in tokens. It returns no credentials or
account details and does not send a model request.

### Classify data

`ctx.session.classify` sends the supplied JSON state and questions to
the [classifier selected in F2](settings.md#model), not the chat
model. The [host](../packages/model/src/access/classifier.ts) handles
credentials and records usage as a side request. It returns answers by
question name, or `undefined` if the classifier is off, unavailable or
cancelled. Pass an optional `signal` to cancel just this call.
Switching sessions or unloading cancels it too.

```ts
const answers = await ctx.session?.classify({
	state: { subject: 'How do I run the tests?' },
	questions: {
		help: {
			type: 'bool',
			instructions: 'Is the sender asking for help?',
			criteria: { true: 'Requests help', false: 'Only shares news' },
		},
	},
});
if (answers?.help?.type === 'bool')
	return String(answers.help.probability);
```

For `choice`, map labels to descriptions in `criteria`. For `score`,
supply a list of criteria. See the
[question and answer types](../packages/domain/src/harness-api/session.ts).

### Call an extension tool

[`session.call_tool(name, input?, options?)`](../packages/app/src/extensions/session.ts)
looks up an extension tool on each call. It returns result text, not a
parsed object. Tools for scripts only (`codemode: 'only'`) can be
called; built-in tools are unavailable. The tool's optional
`check_command(input)` can reject the call before dispatch. Tool hooks
still run on dispatched calls. An unavailable, blocked or failed call
rejects, and switching sessions cancels the call.

For example, install [Workflows](workflows.md) and load this extension
to add `/inspect-replay`:

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'inspect-replay',
		description: 'Inspect saved cases without running trials',
		async run(_, { session }) {
			if (!session) return 'No active session.';
			return session.call_tool('workflow', { action: 'inspect' });
		},
	});
}
```

Pass `{ structured: true }` as the third argument when you need the
full text of a structured result. Parse and validate it yourself, as
[Agents](https://github.com/svarness/svarness/blob/main/extensions/agents/src/messaging.ts)
does for peer discovery.

### Run a background command

Use [`session.tasks`](../packages/app/src/extensions/session.ts) for
the same [background tasks](shell.md#background-tasks) as `/tasks`,
the model and Code Mode. The handle belongs to the current session.
Local `!!` commands are not available to extensions.

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'project-tests',
		description: 'Run tests or check an earlier run by ID',
		takes_args: true,
		async run(args, { session }) {
			if (!session) return 'No active session.';
			const { tasks } = session;
			const task = args.trim()
				? await tasks.status(args.trim())
				: await tasks.start({ command: 'pnpm test' });
			return `${task.id}: ${task.status}\n${task.output}`;
		},
	});
}
```

`start` returns a snapshot without waiting for the process to exit.
Pass `timeout_seconds` to limit the run or `wake: true` to request a
model follow-up on completion. `await tasks.list()` returns masked
snapshots, including finished tasks. `await tasks.cancel(id)` waits
for the task to stop and returns the final snapshot. Use
`await tasks.status(id)` to check status, output and exit code.

The [task tools](../packages/model/src/tools/task.ts) run tool hooks.
Starts also pass through the `run_command` call hook. A blocked call
or a result hook replacing a snapshot rejects the request. This
includes `list()`, which reads each task through `status`.

### Read session usage

`ctx.session.usage()` returns a frozen snapshot of the current
session’s [totals](../packages/domain/src/usage.ts): turns, model
requests, tool calls and errors, input, output and cache-read tokens,
`cost_usd` and `duration_ms`. It uses the same
[summary as /usage](../packages/app/src/session/trace.ts), including
agent totals. Side requests contribute tokens and cost. Reading usage
makes no model request. Switching sessions invalidates the handle.

## Observe session changes

Subscribe with `api.on('session_start', handler)` and
`api.on('session_end', handler)`. Both receive a snapshot with `id`,
`workspace`, `reason` and `signal`, not a command context. Neither
needs Agents.

- Start runs once for the current session when the extension is ready,
  including a late subscription, then on each switch. The reason is
  `new`, `resume` or `branch`.
- End runs with the same ID and an aborted signal before the next
  start (`switch`) or on unload or shutdown (`dispose`).
- The [event dispatcher](../packages/app/src/extensions/lifecycle.ts)
  calls handlers without waiting for promises. Use the start signal to
  cancel work when the session ends.

## Child conversations

`api.conversations()` returns a
[scope](../packages/domain/src/harness-api/conversations.ts) for this
extension and the current parent conversation, or `undefined`. It is
not a roster of another extension's children.

- `scope.create(spec, tools?, ports?, bind?)` queues the task. Supply
  `name` and `task` in `spec`. Its optional `tools` selects tool
  groups; the second argument adds extension tools. Return false from
  `spec.inherit_tool(name)` to omit an inherited extension tool from
  this child without changing the parent's tools.
- Your extension schedules `child.run()` for queued work. Read
  `child.status`, `child.report` and `child.error` after a turn. Send
  follow-ups with `child.deliver(text, mail?, receipt?, display?)`.
  See [message display](#mentions-and-notices). Call `child.finish()`
  when done or `child.stop()` to interrupt.
- For nested work, `bind` receives a scope rooted at the child. Return
  its tools and an async `dispose()`. The
  [host](../packages/app/src/agent/host.svelte.ts) drains the nested
  conversations before `child.closed` resolves. If you supplied a
  [workspace](#workspace-adapters), close it after that promise
  settles.
- Use `ctx.ui.view_conversation({ child, send, back })` to show the
  child and `ctx.ui.view_conversation()` to leave. For saved sessions,
  use `ctx.ui.saved_conversations()`, `ctx.ui.parent_conversation()`
  and `ctx.ui.resume_conversation(id)`.

[Agents](https://github.com/svarness/svarness/blob/main/extensions/agents/src/extension.ts)
registers a tool source for its team and peer inbox. It listens for
`user_sent` to update the roster and `session_end` to detach the team.

## Mentions and notices

Call `api.register_mentions(provider)` during setup. Supply picker
titles, a command prefix and an async `targets(scoped, signal)`. Each
[target](../packages/domain/src/peer-mail.ts) supplies a command or a
`send(body)` function. A command target after prose stays inline until
submission; at the start, completion inserts the command prefix. Call
the returned function with indicator text for the current session, or
without text to clear it.

Register readers for a clickable footer item (`api.register_footer`),
a text notice (`api.register_notice`) or a usage detail for a name
(`api.register_usage_detail`). Call `api.invalidate()` when a dynamic
contribution changes. Each
[notice](../apps/terminal/src/transcript/notice-box.svelte) shows its
first line. Click it to reveal any remaining lines as plain text.

Use `session.enqueue(text, receipt?, display?)` for a steering
message. The model receives `text`. An optional
[display](../packages/domain/src/harness-api/session.ts) with `sender`
and `body` gives the queue a preview and the transcript an expandable
message. Set `heading` to replace “Message from …”, `preview: true` to
append the first line, `expanded: true` to start open and `changes` to
show a change count. The same display works with `child.deliver` and
`inbox.deliver(mail, text, source?, receipt?, display?)`. Create the
[inbox](../packages/domain/src/harness-api/conversations.ts) with
`api.inbox<T>()` to keep typed mail alongside the text.

`session.record_delivery(channel, post, recipient, outcome)` records a
receipt, not a new message.

[Collaboration](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/messaging.ts)
checks the `agents.messaging` value supplied by Agents. It owns room
storage and imports saved records through
`session.legacy('collaboration', destination)`. This returns unknown
data. Retries need the same
[stored destination ID](https://github.com/svarness/svarness/blob/main/extensions/collaboration/src/handoff.ts).

## Turns and replay

The [session](../packages/app/src/extensions/session-records.ts)
provides data, not a replay runner:

- `turns()` returns the phase, optional title and one-based turn
  summaries with masked prompts and applied edit counts.
  `export_turn(turn)` returns a local handle, not prompt or file text.
- `trace()` and `model_history()` return recorded activity when
  available. Use `redact(text)` to mask text before displaying it.
- `can_write()` checks write access. `await allow_run(reason)` checks
  command access and project trust and returns a boolean.

[Workflows](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/extension.ts)
resolves the CLI's
[evaluation library](../packages/eval/src/library/index.ts) relative
to `api.runtime_url`. It registers `/eval`, `workflow` and
`workflow_advice` directly. The extension
[parses save arguments](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/capture.ts)
and
[passes the selected turn handle to the library](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/save.ts).
Its
[tool](https://github.com/svarness/svarness/blob/main/extensions/workflows/src/tool.ts)
allows only `inspect`, `preview` and `verify` through
`session.call_tool`. Verification runs project checks and requires
[trust](trust.md).

## Workspace adapters

Implement
[`WorkspaceAdapter`](../packages/domain/src/harness-api/workspace.ts)
to run a child conversation's file operations and commands in another
workspace. File methods receive absolute paths. Report filesystem
errors with codes such as `ENOENT`. For a write, compare the expected
contents and return `'stale'` if they changed.

Pass `api.helpers.workspace(adapter)` as the third argument to
`scope.create`. The
[helper](../packages/app/src/extensions/workspace.ts) connects path
resolution, paged reads, editing, shell commands, codemode and views.
For an existing local checkout, use `await scope.checkout?.(root)`
instead. Check for `undefined` before creating the child. Your
extension creates and cleans up the checkout.

[Sandboxes](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/registration.ts)
offers a `WorkspaceManager` under the key `workspace`. Agents reads
that value and calls `open(provider, name, files)`. The manager
decides whether to use the optional user file plan. It returns the
branch, workspace operations and `close()` to return changes. This
agreement between the two extensions is separate from the host's
adapter.

[Helpers](../packages/app/src/extensions/helpers.ts) include
`inside(path, root)` for resolved paths and `await git_identity(cwd)`
for a commit name, email, Git arguments and optional fallback note.
`fetch_no_idle_timeout(url, init)` sends HTTP or HTTPS with no idle
limit. It returns the response without following redirects. Pass
`init.signal` to cancel the request or response body.
`error_text(error)` returns the message of a thrown value and
`has_code(error, 'ENOENT')` tests an error's `code`.

## Add a sandbox provider

The [Sandboxes extension](sandboxes.md) reads
`api.provided('sandbox.provider')`. To contribute a provider, call
`api.provide('sandbox.provider', entry)` during setup. The
[entry contract](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/contracts.ts)
belongs to Sandboxes, not the CLI. Its `load()` returns a factory for
opening, listing, checking and deleting sandboxes.

[Sandboxes](https://github.com/svarness/svarness/blob/main/extensions/sandbox/src/providers/registered.ts)
validates each entry and skips invalid or duplicate IDs. Support
`open` or `none` networking and omit `key`. The provider implements
the isolation.
