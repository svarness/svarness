---
title: Extension commands and terminal UI
description:
  Add a slash command, F2 settings, questions, forms, interactive
  views, keyboard shortcuts, attachments or a theme.
---

# Extension commands and terminal UI

An extension describes its UI with data and callbacks. The terminal
renders it, so you don't need to import Svelte or OpenTUI. Start with
[a single command](custom-extensions.md#add-a-command) or use the
[extension API](extension-api.md) to add tools and hooks.

- [Ask a question](#ask-a-question) or [show a form](#forms).
- [Build an interactive view](#interactive-views) or
  [show a live feed](#live-feeds).
- [Edit the composer and handle keys](#edit-the-composer-and-handle-keys),
  [send an attachment](#send-an-attachment) or
  [register a theme](#register-a-theme).

Follow the [UI style guide](style-guide.md) for layout, colour and
typography. For a picker, supply a label and description separately.
For a [command report](#command-reports), supply rows with labels and
values. In an [interactive view](#interactive-views), use
`border: ['left']` for a rail, a bold text node for a key and a muted
one for its action.

## Add a command and an F2 setting

This file adds `/where`. Change _Show folder_ in F2 → Extensions and
run `/where` again. The function returned by `register_setting` reads
the current value without a reload.

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	const formats = [
		{ value: 'full', label: 'Full path' },
		{ value: 'short', label: 'Name only' },
	];
	const show = api.register_setting({
		key: 'folder',
		label: 'Show folder',
		hint: 'How /where shows the workspace.',
		options: formats,
		default: 'full',
	});
	api.register_command({
		name: 'where',
		description: 'Show the workspace folder',
		get_argument_completions(prefix) {
			return formats.flatMap(({ value, label }) =>
				value.startsWith(prefix) && value !== prefix
					? [{ id: value, label }]
					: [],
			);
		},
		run(args) {
			if ((args || show()) === 'full') return api.cwd;
			return api.cwd.split('/').pop() || api.cwd;
		},
	});
}
```

- `register_setting` saves values by extension identity (file path or
  installed package entry) and `key`. Keys must be unique within an
  extension. For choices, option values must be distinct and include
  `default`.
- Call `api.register_command` during setup with the name without `/`.
  `run(args, ctx)` gets the arguments as text. Return a string, a
  [command report](#command-reports) or nothing. `takes_args: true`
  puts the command in the composer for you to finish. `changes: true`
  [queues it](queue.md#commands-during-a-reply) until the current
  reply ends.
- Type `/where sh` and press Tab to insert `short`. The optional
  `get_argument_completions(prefix, context)` receives the full
  argument text and returns matches synchronously. The picker shows
  `label` and an optional `description`. Tab or Enter replaces the
  argument text with `id`. Return `[]` for no matches or a finished
  argument.
- The optional second argument supplies
  `context.saved_conversations()`. Combine the
  [saved IDs and names](../packages/domain/src/harness-api/index.ts)
  with your own live entries for completions.
- `ctx.after_command(callback)` runs after the command returns and the
  terminal clears the unchanged command text. For example, use
  `ctx.after_command(() => ctx.ui.resume_conversation(id))` to open a
  saved conversation.

### Command reports

Return a [CommandReport](../packages/domain/src/command/report.ts) to
show grouped results above the composer. Numbers align in columns.
Click a collapsed section title to show its rows. Actions are hints,
not buttons. The
[terminal renderer](../apps/terminal/src/ui/report.svelte) uses the
current theme.

```ts
api.register_command({
	name: 'checks',
	description: 'Show check results',
	run: () => ({
		title: 'Checks',
		summary: '1 passed',
		sections: [
			{
				title: 'Results',
				rows: [{ label: 'Build', value: 'Passed', tone: 'success' }],
			},
		],
		actions: [
			{ command: '!pnpm run build', description: 'Run again' },
		],
	}),
});
```

### Editable text and numbers

Use `kind` instead of `options` for an input. In F2 → Extensions,
press Enter to edit, Enter to save or Esc to cancel. The editor trims
surrounding whitespace. Text can be empty; numbers must be finite.

```ts
const images = api.register_setting({
	kind: 'text',
	key: 'images',
	label: 'Images',
	hint: 'Comma-separated provider=image pairs.',
	placeholder: 'none',
	default: '',
});
const limit = api.register_setting({
	kind: 'number',
	key: 'limit',
	label: 'Jobs at once',
	hint: 'How many jobs can run at once.',
	default: 2,
	validate: (n) =>
		Number.isSafeInteger(n) && n > 0
			? undefined
			: 'Enter a positive integer.',
});
```

`images()` returns a string and `limit()` a number. Both inputs accept
an optional `placeholder` and a synchronous `validate(value)`. Return
`undefined` to accept the value or an error message to keep the editor
open without saving. An invalid default fails registration. If a saved
value fails validation, the
[settings reader](../packages/app/src/settings/extension/choices.svelte.ts)
uses the default without overwriting the saved value.

## Live settings groups

Call `api.register_settings_group(group)` during setup to add a
settings page under F2 → Extensions (a single group opens directly
from the extension's row alongside its `Enabled` switch). Supply a
`key` unique within the extension, a `label`, a `hint` and `empty`
text. Set `group` on a registered choice, text or number field to that
key. F2 finds the field by label both inside the page and from the
main search.

The [host](../packages/app/src/settings/extension/settings.svelte.ts)
calls `subscribe(publish)` after setup. Call `publish(toggles, lines)`
with the full list of toggles and optional report lines. Use
`publish([], lines)` for a report with only editable fields. Return an
unsubscribe function for unload.

The group's optional `on_change(key)` runs once after a field's value
changes and saves. Read the new values with the functions returned by
`register_setting`. Failed validation leaves the report unchanged.

```ts
const prefix = api.register_setting({
	group: 'notes',
	key: 'prefix',
	kind: 'text',
	label: 'Note prefix',
	hint: 'Text before each note.',
	default: '',
});
let refresh: (() => void) | undefined;
api.register_settings_group({
	key: 'notes',
	label: 'Notes',
	hint: 'Note display.',
	empty: 'No notes',
	subscribe(publish) {
		refresh = () => publish([], [`Preview: ${prefix()}Example`]);
		refresh();

		return () => {
			refresh = undefined;
		};
	},
	on_change: () => refresh?.(),
});
```

Moving a field into a group keeps its saved value if the extension
identity and field key stay the same. The
[settings reader](../packages/app/src/settings/extension/choices.svelte.ts)
looks up only extension-scoped keys, and edits save only to that
extension's key.

Each toggle has a stable `key`, `label`, `hint`, `value` and a
`toggle()` function. Its optional `tone` is `muted`, `success`,
`warning` or `danger`. Enter or either arrow calls `toggle()`. The
extension saves the change and publishes new values. A thrown error
appears in the panel.

`await api.open_url(url)` uses the
[system opener](../packages/app/src/system.ts). It returns whether the
opener started, not whether sign-in succeeded.

## Ask a question

Commands, key handlers and hooks get `ctx`. Its `signal` aborts on
session change, unload or cancellation of the associated turn. These
prompts share the [question panel](ask-user.md#other-prompts):

- `await ctx.ui.confirm(question, detail)` returns true only for Yes.
  `detail` is optional.
- `await ctx.ui.select(question, options)` returns the chosen string.
  Use distinct, non-empty strings.
- `await ctx.ui.input(question)` returns typed text. Both `input` and
  `select` return `undefined` on dismissal or cancellation.
- `ctx.ui.notify(text)` shows a notice below the composer. Outside a
  handler use `api.notify(text)`.

### Forms

`await ctx.ui.form(questions)` accepts 1 to 8 required questions. Omit
`options` for a text field. For a choice, supply 1 to 30 options with
distinct labels. Typed answers are allowed by default. Set
`free_text: false` to restrict answers to the list or
`multi_select: true` to allow several picks. Both settings require
options.

This file adds `/count-messages`. Try answering the second question
first. The results still come back in question order.

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'count-messages',
		description: 'Count messages by role',
		async run(_args, ctx) {
			if (!ctx.session) return;
			const answers = await ctx.ui.form([
				{ question: 'Report title?' },
				{
					question: 'Which messages?',
					options: [{ label: 'user' }, { label: 'assistant' }],
					multi_select: true,
					free_text: false,
				},
			]);
			if (!answers) return;
			const roles = answers[1]!.picked;
			const messages = ctx.session.history();
			const rows = messages.filter((m) => roles.includes(m.role));

			return answers[0]!.text + ': ' + rows.length;
		},
	});
}
```

Even one question returns an array of `{ picked, text? }`. Each
`picked` holds labels, not indexes. Dismissal or cancellation returns
`undefined`, not partial answers. Invalid forms reject before opening.
[Forms](../packages/app/src/extensions/forms.ts) wait for a pending
question by default. Pass `{ queue: false }` as the second argument to
reject instead.

`api.helpers.form.parse(input)` checks a JSON array against the same
[form rules](../packages/app/src/extensions/forms.ts) without opening
a panel. It returns normalized `questions` or a `problem` message. The
helper exposes `max_questions`, `max_options` and `selection(answer)`
for the trimmed text and review label.

### Single-step panels

`await ctx.ui.panel(prompt, signal)` queues a panel with a `title` and
`kind`. Esc or cancellation returns `undefined`. Pass an optional
abort signal to close just this panel, even while queued.

- `pick` returns the chosen option's `id`, not its `label`.
- `input` and `secret` return text. `secret` masks it. Set `value` to
  prefill a field or `allow_empty: true` to accept blank input.
- `busy` shows progress until dismissed or cancelled. Closing it does
  not stop the work itself.

In a `pick` panel, type to
[filter labels](../packages/presentation/src/commands/picker.ts), move
with ↑ and ↓, and press Enter to select. An option's optional `search`
string adds filter terms without showing them in the list. Each
[panel](../apps/terminal/src/extensions/prompt.svelte) starts with a
fresh filter. For example, inside an async command handler:

```ts
const format = await ctx.ui.panel({
	kind: 'pick',
	title: 'Export format',
	options: [
		{ id: 'md', label: 'Markdown' },
		{ id: 'txt', label: 'Plain text' },
	],
});
if (format === undefined) return;
```

### Live feeds

Use `ctx.ui.panel` with `kind: 'feed'` for a changing list. On mount,
`subscribe(publish)` returns a cleanup function. Publish the complete
list of rows, each with a stable `id`, one-line `label` and full
`detail`. By default, Enter or a click expands a row. Esc goes back or
closes the panel.

Set `selectable: true` to choose a row instead. Enter or a click
closes the panel and returns the row's `id`. The highlight follows
that ID as rows move or change labels. If the row disappears, the
first remaining row is highlighted. An empty list has nothing to
choose.

Esc from the list, cancellation and `publish()` without rows all
return `undefined`. Cleanup runs on unmount, including cancellation
and reload.

[Example](extension-examples.md#live-feed) •
[Renderer](../apps/terminal/src/extensions/feed.svelte)

## Interactive views

Check for `ctx.ui.view` before opening a full-screen view. It is
available when the terminal is mounted. Like a panel,
`await ctx.ui.view(spec, signal)` waits its turn, takes focus without
editing the chat draft and resolves on close. The optional signal can
cancel a queued or open view.

- Supply a `title` and a synchronous `render(view)` that returns a
  [node tree](../packages/domain/src/harness-api/view.ts). Use
  `view.width` and `view.height` for the space inside the frame in
  terminal cells. The host renders again on resize. Use `grow: 1` to
  fill remaining space, or size a node in cells or percentages.
- Set `frame: false` on the view to use the entire terminal without
  the title, Esc hint or outer border. Esc still works. Rows, columns
  and boxes have no border by default. Use `border: true` for a
  rounded frame or [choose individual edges](style-guide.md#frames).
- Set `tab_title` on the view for a temporary terminal tab label. A
  getter can return the current selection on each refresh. This does
  not rename the session or override the
  [tab title setting](settings.md).
- In a view action, use `await view.panel?.(prompt)` to open a
  [panel](#single-step-panels) over the view. Esc dismisses the panel
  and restores focus. Closing the view cancels open and queued panels
  belonging to it. A top-level `ctx.ui.panel()` waits for the view to
  close instead.
- Set `follow: true` on a scroll area to start at the bottom and
  follow new entries. Scrolling up pauses following. Return to the
  bottom with End while the scroll area has focus to resume.
- Give controls unique, stable `id`s. With the same parent and ID,
  reordering siblings preserves input drafts and scroll positions.
  Without an ID, identity follows position. A button with
  `selected: true` stays highlighted when focus moves elsewhere.
- Inputs manage their own drafts unless you supply a `value` and
  update it in `on_input(text)`. Set `multiline: true` for a growing
  editor with Shift+Enter for newlines. Its optional `title` and
  `tone` label and colour the border. The editor never sends text to
  the model.
- Use a [view node](#rich-replies) to display a restricted template
  with JSON data or replay a generated view.
- Use a [section](#expandable-sections) to group controls under a
  header that opens and closes.
- Tab and Shift+Tab move between section headers, buttons, inputs,
  composers and scroll areas. Click or press Enter on a button to call
  `on_press()`. Enter in an input calls `on_submit(text)`. Actions
  redraw the view, including when an async action finishes.
- `on_key(key, view)` gets the first chance to handle a key. Return
  `true` to consume it and redraw. Read `view.focused` or call
  `view.focus(id)` to move focus. Esc closes the view unless handled.
- Subscribe to external updates in `mount(view)` and return a cleanup
  function. Call `view.refresh()` when data changes. Closing with
  `view.close()`, cancellation, session switch or unload aborts
  `view.signal` and unmounts the view.

[Counter](extension-examples.md#interactive-view) •
[Multiline notes](extension-examples.md#multiline-notes) •
[Renderer](../apps/terminal/src/extensions/view.svelte)

### Images in views

Use an `image` [node](../packages/domain/src/harness-api/view.ts) in a
full-screen or side view. Pass a workspace path, an HTTP(S) URL, or an
object with base64 `data`, such as an attachment from a composer. The
host uses `alt` if it cannot display the image. Both image and
Markdown nodes follow [Image display](settings.md#image-display).

```ts
await ctx.ui.view?.({
	title: 'Chart',
	render: () => ({
		type: 'image',
		source: 'chart.png',
		alt: 'Sales by month',
	}),
});
```

### Side views and reply actions

Use `ctx.ui.side_view?.(spec, signal)` to open the same view beside
chat, or below the transcript in a narrow terminal. It takes focus and
returns immediately. Alt+S switches focus without closing the view or
clearing the chat draft. Only the focused view receives keys. Esc in
the view closes it. Opening another side view replaces it and aborts
its `view.signal`. A side view shares the
[pin column](widgets.md#pinned-widgets) and leaves the terminal tab
title unchanged.

Register a reply action during setup to show a label on matching
assistant replies. The click handler receives the selected reply's
text and optional [structured parts](#rich-replies). For recorded file
edits, `reply.changes` has the path, status and masked before and
after text from that reply, not the current working tree. Check
`omitted` before using file contents from history. For example:

```ts
api.register_reply_action({
	label: 'Read alongside chat',
	visible: (reply) => Boolean(reply.text),
	run(reply, ctx) {
		ctx.ui.side_view?.({
			title: 'Reply',
			render: () => ({
				type: 'scroll',
				grow: 1,
				children: reply.parts ?? [
					{ type: 'markdown', content: reply.text },
				],
			}),
		});
	},
});
```

Use `await ctx.ui.copy_text?.(text)` to copy text from a command or
view. It returns `true` if the host clipboard accepted the write or
the terminal received a copy request. The terminal cannot confirm that
the system clipboard changed. In `on_key`, start the copy and return
`true` synchronously to consume the shortcut.

### Rich replies

A `view` node takes a `name`, a [restricted template](views.md) and
JSON `data`. The terminal uses the
[chat renderer](../apps/terminal/src/directives/view/host.svelte). It
never runs the original data-gathering script. An invalid template or
oversized snapshot shows a warning in place of that view.

```ts
await ctx.ui.view?.({
	title: 'Palette',
	render: () => ({
		type: 'view',
		name: 'Sunset',
		template:
			'<Text><Span fg={data.sky} bg={data.lake}>▀▀▀▀</Span></Text>',
		data: { sky: '#ff973e', lake: '#014ab8' },
	}),
});
```

For assistant replies containing generated views, `parts` holds
Markdown and view nodes in display order. Read it on `child.report`,
entries in `child.transcript`, or messages from
`session.history({ structured: true })`. These are
[masked copies](../packages/app/src/extensions/reply.ts) without
scripts, hidden thinking or tool inputs. The data can include fields
the template doesn't display. Use `text` as a fallback rather than
rendering both.

```ts
const reply = ctx.session
	?.history({ structured: true })
	.findLast((message) => message.role === 'assistant');
if (reply) {
	await ctx.ui.view?.({
		title: 'Last reply',
		render: () => ({
			type: 'scroll',
			children: reply.parts ?? [
				{ type: 'markdown', content: reply.text },
			],
		}),
	});
}
```

### Expandable sections

Keep `open` in the extension and update it in `on_toggle`. Click the
header or focus it and press Enter or Space. Supply the children in
both states so the terminal can animate the closing rows. Tab skips
closed sections' contents. If the focused control is inside a section
that closes, focus returns to the header. Keep editable drafts in the
extension with `value` and `on_input` to restore them after reopening.

The [renderer](../apps/terminal/src/primitives/view-tree.svelte) uses
the same expansion as chat. Initial rendering and content refreshes
don't animate. F2 → Reduce motion makes toggles immediate.

```ts
let open = false;
await ctx.ui.view?.({
	title: 'Review',
	render: () => ({
		type: 'section',
		id: 'checks',
		label: 'Checks',
		open,
		on_toggle(next) {
			open = next;
		},
		children: [
			{ type: 'text', content: 'Build passed' },
			{ type: 'text', content: 'Tests passed' },
		],
	}),
});
```

### Reuse the composer in a view

Return a [composer node](../packages/domain/src/harness-api/view.ts)
from `render` for the same growing editor as chat. Each field has its
own draft. Supply `value` and `on_input(text)` to keep drafts when
switching between documents. The
[notes example](extension-examples.md#multiline-notes) shows how to
clear a controlled draft after saving.

- Enter calls `on_submit(text, images)`. Shift+Enter adds a line. Set
  `submit_key: 'ctrl+enter'` for plain Enter to add a line instead.
  The host never runs commands or sends this text to chat.
- Set `language: 'sql'` or another supported code language to
  highlight the whole draft while typing. The submitted text stays
  unchanged.
- Pass `history` oldest first. Up and Down browse these entries only
  at the first and last visual rows. The optional `on_recall(index)`
  receives the original array index, or `undefined` when restoring the
  draft. Use it to restore metadata such as a selected recipient.
- Return a title, a replacement `start` and picker `options` from
  `get_completions(text, caret)`. Up and Down select a match. Tab or
  Enter replaces text from `start` to `end` (default: the caret) with
  its `id`. Offsets count UTF-16 units. Esc dismisses the picker. The
  result can include `on_complete(id)`. Both completion and recall
  callbacks run before `on_input`, even when the text stays the same
  and there is no input event.
- Set `files: true` for the workspace file picker after `@` when there
  are no custom matches. File references remain text. While that
  picker is open, Ctrl+G previews files before the view handles
  navigation.
- Set `images: true` to resolve local image paths on submit. Valid
  paths become numbered markers with corresponding base64 images.
  Otherwise the callback receives the original text and an empty list.
- In `on_key` use `view.composer` to read or edit the focused field.
  To let [extension key handlers](#edit-the-composer-and-handle-keys)
  such as dictation use that field as `ctx.composer`, set
  `extension_keys: true`. The view's own key handler still runs first.

## Edit the composer and handle keys

This file inserts text at the caret on F8 without sending a message.

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('key', (key, ctx) => {
		if (key.name !== 'f8' || !ctx.composer) return;
		if (key.kind === 'press') ctx.composer.insert('Review: ');

		return true;
	});
}
```

- Commands and key handlers can use `ctx.composer` when the draft has
  focus. `text()` and `caret()` read it. `set(text, caret)` replaces
  it, defaulting to the end. Offsets count UTF-16 units, as in
  `String.slice`. A retained handle cannot edit a panel or an
  unfocused draft. `ctx.set_status(text)` supplies a composer title;
  clear it with `ctx.set_status('')`.
- A panel takes focus while open. To edit the draft after a slash
  command, use `ctx.after_command(() => ctx.composer?.insert(text))`.
  The [command handler](../apps/terminal/src/commands/flow.svelte.ts)
  clears the unchanged command first. Returning text from `run` shows
  a notice instead of editing the draft.
- Keys include `name`, `ctrl`, `meta`, `shift` and `kind`. Return
  `true` synchronously to consume a `press` or `repeat`. The first
  handler to claim it owns subsequent repeats and the `release`. Blur
  or unload clears ownership. Not all terminals report releases. The
  [key dispatcher](../packages/app/src/extensions/keys.ts) tries
  handlers in registration order.
- `api.on('blur', handler)` runs when the composer or terminal loses
  focus and on unload. Use it to cancel a held key action.
- `ctx.composer?.meter()` replaces the cursor with a level bar while
  focused. If it returns a handle, call `update(level)` with a level
  from 0 to 7 and `stop()` to restore the cursor. Blur, cancellation
  or starting another meter stops it too.

See [draft access](../apps/terminal/src/extensions/composer.ts) and
[meter](../apps/terminal/src/extensions/meter.ts).

## Send an attachment

In a command or key handler, `ctx.attachments` is available in the
focused, idle main chat with a selected model. Check its `provider`
and `model` before collecting input. The extension supplies one
provider-native content part. The
[request adapter](../packages/model/src/attachment.ts) currently
supports the Responses API.

```ts
const target = ctx.attachments;
if (target?.provider === 'openai') {
	await target.send(
		'Invoice.pdf',
		{ type: 'input_file', file_id: fileId },
		{ model_text: 'Extract the invoice total and currency.' },
	);
}
```

The first argument is the user message shown in chat. By default the
model receives that same text. Optional `model_text` replaces it only
for requests carrying this attachment, not in chat or saved history.
[Message transforms](extension-api.md#transform-messages) can read
both.

The [host](../packages/app/src/extensions/session.ts) checks focus,
conversation and destination again before sending. Only the original
user message gets the attachment, including on tool rounds. History
keeps the text, not the attachment. [Image settings](images.md) apply
on each request. Only inline image data can be resized; the host does
not fetch remote URLs or file IDs. See [Talk](talk.md#native-audio)
for an example that sends a recording.

## Follow the active theme

`ctx.ui.watch_theme(listener)` calls `listener` with the resolved
`ThemePalette` immediately and whenever the theme changes. The palette
includes colours, typography and syntax styles. Call the returned
function to unsubscribe early. Ending the context also unsubscribes.

## Register a theme

Save this file as `desk.mts` in your
[personal extension folder](installing-extensions.md#load-an-extension-automatically).
Run `/reload`, then choose `Desk` in `/theme`.

```ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_theme({
		name: 'Desk',
		base: 'Midnight',
		background: '#182024',
		accent: '#86d5bd',
		syntax: { keyword: '#ebbd88' },
		styles: { keyword: { bold: true }, comment: { italic: true } },
	});
}
```

Only `name` is required. Other fields inherit from a built-in `base`
(`Midnight` by default). Colours use `#RRGGBB`. `styles` can set
`bold` and `italic` for each `syntax` token. The terminal uses its own
font.

Source: [handlers](../packages/app/src/extensions/registry.ts),
[settings](../packages/app/src/settings/extension/choices.svelte.ts)
and
[theme validation](../packages/app/src/settings/registered-theme.ts).
