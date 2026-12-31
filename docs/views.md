---
title: Model-written views
description: The create_view tool, its JSON node types and limits.
---

# Views

The model calls `create_view` with `name` and `script`. The script
runs in the read-only codemode sandbox and returns a JSON view tree
that renders directly in the reply where the call was made. The
"Model-written view" step of `svarness --demo` builds one.

Node types
([packages/domain/src/views.ts](../packages/domain/src/views.ts)):

- `box` — container (`flexDirection`, `gap`, `padding`, `paddingX`,
  `paddingY`, `paddingLeft`, `margin`, `marginTop`, `border`,
  `borderColor`, `backgroundColor`, `width`, `height`, `flexGrow`,
  `flexShrink`, `children`).
- `text` — styled text (`text` / `content`, `fg`, `bg`, `bold`,
  `italic`, `pre`, or inline `children` of strings, `span`, and
  `link`).
- `span` — inline styled span (`text`, `fg`, `bg`, `bold`, `italic`).
- `link` — inline link (`href` must be `http:` or `https:`, `text`,
  `fg`).
- `callout` — highlighted note (`kind`: `info` | `tip` | `warning` |
  `danger`, `title`, `text`).
- `chart` — bar chart or sparkline (`title`, `chart_type`: `bar` |
  `sparkline`, `rows`: `{ label, value }[]`).
- `tree` — file tree (`title`, `paths`: `string[]`).
- `progress` — progress bar (`value`, `max`, `label`).

Limits and safety:

- At most 200 items in one list, 2000 nodes in the whole view, and 32
  levels deep. Views exceeding the item or node limits are cut, not
  refused: excess items are omitted, a line under the view says
  `View cut short: it had too many rows to show.`, and the tool result
  tells the model "The view was cut".
- [View scripts](../packages/local/src/codemode.ts) are read-only (2
  s, 16 MiB, 16 file calls). The returned JSON is limited to 64 KiB
  and the script itself is not saved.
- Saved sessions keep each view's name and validated JSON tree.

Source:
[packages/domain/src/views.ts](../packages/domain/src/views.ts),
[apps/terminal/src/ui/view/render.svelte](../apps/terminal/src/ui/view/render.svelte),
[packages/model/src/tools/view.ts](../packages/model/src/tools/view.ts).
