---
title: Model-written views
description: The create_view tool, its template language and limits.
---

# Views

The model calls `create_view` with `name`, `script` and `template`.
The script runs in the read-only codemode sandbox and returns JSON,
which becomes `data`. The template is a restricted Svelte fragment
that lays `data` out. The view shows in the reply where the call was
made. The "Model-written view" step of `svarness --demo` builds one.

Template rules
([packages/views/src/validate/index.ts](../packages/views/src/validate/index.ts)):

- Components: `Box`, `Text`, `Span`, `Link`, `Callout`, `Chart`,
  `Tree`, `Progress`, each with a fixed prop list.
- Blocks: `{#if}`, `{:else if}`, `{:else}`,
  `{#each list as item, i (key)}` over arrays only, at most 2 deep. A
  view draws at most 200 items in one list and 2000 in the whole view.
- Expressions: `data`, `{#each}` names, literals, template strings,
  arithmetic, comparison, `&&` `||` `??`, `?:`, `!`, `typeof`, arrays,
  plain objects, member reads.
- Calls only `x.m(...)` with `m` in `toFixed`, `toUpperCase`,
  `toLowerCase`, `trim`, `slice`, `join`, `includes`, `startsWith`,
  `endsWith`, `padStart`, `padEnd`, `at`.
- Refused: `<script>`, `<style>`, `<svelte:*>`, lowercase elements,
  comments, `{@html}` and other `{@…}` tags, `{#await}`, `{#key}`,
  `{#snippet}`, directives (`on:`, `bind:`, `use:`, …), spreads, `on*`
  props, functions, `new`, assignment, regex, free calls.
- Limits: 8 KiB template, 32 levels deep. `Link` accepts http(s) only.
- A view over those limits is cut, not refused: items past them are
  not drawn and a line under the view says
  `View cut short: it had too many rows to show.` The `create_view`
  result tells the model "The view was cut", so it can call again with
  a smaller view. Every list draws everything it holds while the lists
  together fit in 2000 (`max_render_items` in
  [packages/views/src/runtime.ts](../packages/views/src/runtime.ts));
  past that the shortest lists keep all of theirs and the longer ones
  share the rest evenly. Top-level lists are shared out first, and the
  lists nested in the rows they draw share what is left. Only the
  lists that would draw count, and the answer depends only on the
  template and the data as it is now, so a view that updates is cut,
  or not, by what it holds now. If the top-level lists use all 2000, a
  nested list draws nothing and shows its `{:else}`, if it has one.

Safety:

- A rejected call returns the reason (the field that is wrong,
  template errors or the script's error) and shows nothing.
- [View scripts](../packages/local/src/codemode.ts) are read-only (2
  s, 16 MiB, 16 file calls). The result is JSON up to 64 KiB. The
  script is not kept. Use `offset` and `limit` for
  `tools.workspace.read` or `limit` for `tools.workspace.list`, as in
  Code Mode.
- The template is validated before the script runs; a rejected one
  runs nothing and the model gets the errors.
- Views compile at run time and link to the modules the app already
  loaded; nothing is imported from disk.
- Saved sessions keep each view's name, template and data. The model
  sees `_View "name" (template + data recorded)_` in its place.

Source: [packages/views/src](../packages/views/src),
[packages/model/src/tools/view.ts](../packages/model/src/tools/view.ts).
