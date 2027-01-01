---
title: Extension examples
description:
  Copy and adapt interactive views, a live feed and hooks for file
  edits, secrets, shell commands and code review.
---

# Extension examples

Copy a code block into a file using the name on its first line. Try it
for one session, for example:

```sh
svarness -e ./confirm-edits.ts
```

Run `/extensions` to check it loaded. To keep it,
[install the file for one project or every project](installing-extensions.md#load-an-extension-automatically)
and run `/reload`. None of these rules is on by default.

[Tool hooks](extension-api.md#handle-tools-and-results) see model
calls, including file and shell calls from codemode. They do not
intercept `!` or `!!` commands you type. Rules for one tool do not
restrict what another tool, agent or program can do. For isolation,
see [sandboxes](sandboxes.md).

## Interactive view

Run `/tally`. Press Enter or click Add. Esc returns to the composer.

```ts
// tally.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'tally',
		description: 'Count selections',
		async run(_, ctx) {
			if (!ctx.ui.view) return 'Tally needs an interactive view.';
			let count = 0;
			await ctx.ui.view({
				title: 'Tally',
				render() {
					return {
						type: 'column',
						gap: 1,
						children: [
							{ type: 'text', content: 'Count: ' + count },
							{
								type: 'button',
								label: 'Add',
								on_press() {
									count++;
								},
							},
						],
					};
				},
			});
		},
	});
}
```

## Multiline notes

Run `/notes`. Shift+Enter adds a line, Enter appends the note and Esc
closes the view. Up recalls a note. Type `/` and press Tab to insert a
checklist prefix. Notes last only while the view is open.

```ts
// notes.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'notes',
		description: 'Open a scratchpad',
		async run(_, ctx) {
			if (!ctx.ui.view)
				return 'The scratchpad needs an interactive view.';
			const notes: string[] = [];
			let draft = '';
			await ctx.ui.view({
				title: 'Notes',
				frame: false,
				mount(view) {
					view.focus('draft');
				},
				render: () => ({
					type: 'column',
					height: '100%',
					children: [
						{
							type: 'scroll',
							grow: 1,
							follow: true,
							children: notes.map((content) => ({
								type: 'text',
								content,
							})),
						},
						{
							type: 'composer',
							id: 'draft',
							history: notes,
							extension_keys: true,
							get_completions(text, caret) {
								if (text !== '/' || caret !== 1) return;

								return {
									title: 'Templates',
									start: 0,
									options: [{ id: '- [ ] ', label: 'Checklist' }],
								};
							},
							title: 'Add note',
							value: draft,
							on_input(text) {
								draft = text;
							},
							on_submit(text) {
								notes.push(text);
								draft = '';
							},
						},
						{
							type: 'text',
							tone: 'muted',
							content: 'Enter save   Esc close',
						},
					],
				}),
			});
		},
	});
}
```

## Live feed

Run `/ticks` and expand the row to see the count change.

```ts
// ticks.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.register_command({
		name: 'ticks',
		description: 'Show a live counter',
		async run(_, ctx) {
			await ctx.ui.panel({
				kind: 'feed',
				title: 'Counter',
				subscribe(publish) {
					let count = 0;
					const tick = () =>
						publish([
							{
								id: 'clock',
								label: 'Elapsed',
								detail: 'Ticks: ' + count++,
							},
						]);
					tick();
					const timer = setInterval(tick, 1000);
					return () => clearInterval(timer);
				},
			});
		},
	});
}
```

## Approve file changes

Ask once per file call, including a batch of replacements. The prompt
shows the path, not a diff. To narrow the rule, ask the agent to adapt
it to ask only for `package.json` and lockfiles.

```ts
// confirm-edits.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('tool_call', async ({ name, input }, ctx) => {
		if (name !== 'edit_file' && name !== 'write_file') return;
		const path = api.helpers.text(input.path);
		const action =
			name === 'edit_file' ? 'Edit' : 'Create or replace';

		if (!(await ctx.ui.confirm(`${action} this file?`, path)))
			return { block: true, reason: 'File change declined.' };
	});
}
```

## Ask only about writes outside the workspace

Use this instead of approving every edit. It checks the local path,
following symlinks. For a new file it checks the closest existing
parent. If the check fails, it asks before proceeding.

```ts
// confirm-outside.ts
import { realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import {
	dirname,
	isAbsolute,
	relative,
	resolve,
	sep,
} from 'node:path';
import type { HarnessApi } from 'svarness';

async function existing_parent(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch (error) {
		if (
			error instanceof Error &&
			'code' in error &&
			error.code === 'ENOENT' &&
			dirname(path) !== path
		)
			return existing_parent(dirname(path));
		throw error;
	}
}

export default async function (api: HarnessApi) {
	const root = await realpath(api.cwd);

	api.on('tool_call', async ({ name, input }, ctx) => {
		if (name !== 'edit_file' && name !== 'write_file') return;
		const path = api.helpers.text(input.path);
		const target = resolve(
			root,
			path.startsWith('~/') ? homedir() + path.slice(1) : path,
		);
		const parent = await existing_parent(target).catch(
			() => undefined,
		);

		if (parent) {
			const from = relative(root, parent);
			if (
				!isAbsolute(from) &&
				from !== '..' &&
				!from.startsWith(`..${sep}`)
			)
				return;
		}

		if (
			!(await ctx.ui.confirm(
				'Allow an outside or unresolved write?',
				target,
			))
		)
			return { block: true, reason: 'File change declined.' };
	});
}
```

## Review without editing or running commands

Leave `read` and `list` available. Add `codemode` to the list to block
scripts as well. This is not a read-only sandbox.

```ts
// read-only-tools.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('tool_call', ({ name }) => {
		if (['write_file', 'edit_file', 'run_command'].includes(name))
			return {
				block: true,
				reason:
					'Review only. Describe the proposed changes instead of editing files or running commands.',
			};
	});
}
```

## Keep file tools away from .env files

Check the requested filename, not symlink targets or what a shell
command reads. This also matches `.env.example`. The reason suggests
`nopeek`; the extension does not install or run it. To omit variables
from local commands, use [Hidden env vars](shell.md#environment).

```ts
// protect-env.ts
import { basename } from 'node:path';
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('tool_call', ({ name, input }) => {
		if (!['read', 'edit_file', 'write_file'].includes(name)) return;
		const file = basename(api.helpers.text(input.path));

		if (file === '.env' || file.startsWith('.env.'))
			return {
				block: true,
				reason:
					'Leave .env files alone. Use pnpx nopeek list for key names or pnpx nopeek run to pass selected keys to a command.',
			};
	});
}
```

## Split a question and answer

Send
`Give me a trivia pair as Q: question then A: answer on a new line.`
The [message transform](extension-api.md#transform-messages) waits for
the whole reply, then puts the question in place of that prompt and
leaves just the answer below it. Other prompts stream normally.

```ts
// trivia.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	const pending = new WeakMap<object, string>();
	const prompt =
		'Give me a trivia pair as Q: question then A: answer on a new line.';

	api.on(
		'message_transform',
		({ stream, user, assistant, final }) => {
			if (user !== prompt) return;
			const text = (pending.get(stream) ?? '') + assistant;

			if (!final) {
				pending.set(stream, text);

				return { assistant: '' };
			}

			const pair = /^Q: (.+)\nA: (.+)$/s.exec(text);

			return pair
				? { user: pair[1], assistant: pair[2] }
				: { assistant: text };
		},
	);
}
```

## Mask likely secrets in tool results

Replace text before the model sees it. This does not change files,
images or the environment, and the detector can miss secrets.

```ts
// redact.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('tool_result', (result) => ({
		text: api.helpers.redact(result.text),
	}));
}
```

## Confirm destructive commands

Ask before commands matching patterns you want to guard. This checks
command text, not shell parsing or Git state. To ask about every
command instead, use
[the shell confirmation example](custom-extensions.md#ask-before-a-shell-command).

```ts
// confirm-destructive.ts
import type { HarnessApi } from 'svarness';

const risky = [
	/\brm\s+-(?:[a-z]*r[a-z]*f|[a-z]*f[a-z]*r)\b/,
	/\bgit\s+reset\s+--hard\b/,
	/\bgit\s+clean\b/,
	/\bgit\s+push\b[^\n]*(?:--force\b|-f\b)/,
];

export default function (api: HarnessApi) {
	api.on('tool_call', async (call, ctx) => {
		if (call.name !== 'run_command') return;
		const command = api.helpers.text(call.input.command);

		if (
			risky.some((pattern) => pattern.test(command)) &&
			!(await ctx.ui.confirm('Run destructive command?', command))
		)
			return {
				block: true,
				reason: 'The user declined this command.',
			};
	});
}
```

## Require a command timeout

Block a missing or excessive timeout and tell the model how to retry.
The hook does not change the arguments or supply a default.

```ts
// require-timeout.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	api.on('tool_call', ({ name, input }) => {
		if (name !== 'run_command') return;
		const seconds = Number(input.timeout_seconds);

		if (!(seconds > 0 && seconds <= 600))
			return {
				block: true,
				reason:
					'Set timeout_seconds to a positive number up to 600. Use 120 for routine commands.',
			};
	});
}
```

## Apply project coding preferences

This example asks for pnpm instead of npm and checks new text in
Svelte edits, including batches. It checks strings, not syntax or the
final file.

```ts
// coding-preferences.ts
import type { HarnessApi } from 'svarness';

export default function (api: HarnessApi) {
	const { text } = api.helpers;
	api.on('tool_call', ({ name, input }) => {
		if (name === 'run_command' && /^npm\b/.test(text(input.command)))
			return {
				block: true,
				reason: 'Rule "use-pnpm": Use pnpm in this repo.',
			};

		if (name !== 'write_file' && name !== 'edit_file') return;
		if (!text(input.path).endsWith('.svelte')) return;
		const edits = Array.isArray(input.edits) ? input.edits : [input];
		const added = [
			text(input.contents),
			...edits.map((edit) => text(edit?.new_text)),
		];

		if (added.some((value) => value.includes('$effect(')))
			return {
				block: true,
				reason:
					'Rule "no-new-effect": Derive the value or use an event handler.',
			};
	});
}
```
