---
title: Components in replies
description:
  Inline status badges, key hints, file links and block components in
  replies.
---

# Components in replies

Replies are Markdown (Penguin-Flavoured: `_emphasis_`, `*strong*`,
fenced code, ATX headings, `<https://…>` links). The model can also
place small components with directives.

## Inline directives

Use `:name[label](args)` within a sentence. The label is plain text.

| Example                                     | Appearance                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------- |
| `Build :status[Passed](kind=success).`      | A badge. `kind` is `info` (default), `success`, `warning` or `danger`. |
| `Press :key[Ctrl+P] to pin.`                | A highlighted key combination.                                         |
| `Open :file[config](path="src/config.ts").` | Click the label to preview a file.                                     |

In [F2 → Appearance](settings.md#appearance), select Status badges and
use ←/→ to preview the styles. Solid and Padded fill the badge with
the status colour. Soft colours the text instead. Quiet shows a symbol
and muted text without a background. Keyboard hints and file links
stay the same.

Unknown names, invalid arguments and URLs in `path` leave just the
label. See
[inline styles](../packages/presentation/src/markdown/cells.ts) and
[file previews](keys.md).

## Block directives

A leaf is one line, `::name(key=value)`. A container wraps a Markdown
body between `:::name(key=value)` and `:::`. Quote values with spaces.

| Directive                                     | Example                                           |
| --------------------------------------------- | ------------------------------------------------- |
| `:::callout(kind=info\|tip\|warning\|danger)` | `:::callout(kind=tip)` / `Run the tests.` / `:::` |
| `:::chart(type=bar\|sparkline, title?)`       | body: `- core: 14` lines or a two-column table    |
| `:::tree(title?)`                             | body: nested list, folders end in `/`             |
| `::progress(value, max=100, label?)`          | `::progress(value=3, max=5, label="Steps")`       |
| `:::details(summary)`                         | starts collapsed, left click opens                |
| `::usage(scope=session\|workspace)`           | [Live usage totals](usage.md)                     |

- If the model opens a container with two colons instead of three, the
  renderer recovers it when a `:::` line arrives before the next
  directive. The saved text stays unchanged. Without a closing line,
  the warning appears when the reply ends
  ([reply/containers.ts](../apps/terminal/src/ui/reply/containers.ts)).
- Bad arguments or an unknown name show `⚠ ::name: <error>` and the
  body, never a crash.
- Components receive data only, never code or HTML.
- `::change` marks a file change. In saved replies, `::check` marks a
  recorded check result. Both are internal; model-written ones render
  as nothing.
- The model's prompt for these is generated from the specs, so the two
  cannot disagree.

## Built-in commands

Command results can use the same public block directives as replies. A
[notice](../packages/presentation/src/notice.ts) can mix text lines
with blocks containing `directive`, `args` and an optional `body`
(literal text or a list of strings).
[The renderer](../apps/terminal/src/transcript/notice-box.svelte) does
not parse names or command output as Markdown. See
[`/usage`](../packages/app/src/usage-text.ts) for charts, progress
bars and expandable details.

Source:
[packages/directives/src/specs.ts](../packages/directives/src/specs.ts),
[packages/markdown/src/policy.ts](../packages/markdown/src/policy.ts),
[apps/terminal/src/ui/directives/directive.svelte](../apps/terminal/src/ui/directives/directive.svelte).
