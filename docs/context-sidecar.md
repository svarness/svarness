---
title: Context sidecar
description:
  Oversized tool output stored locally and searched on demand.
---

# Context sidecar

With Context sidecar on in F2, the model gets a source ID and a
preview of long results. The sidecar stores the text after
[result hooks](extension-api.md#handle-tools-and-results) run.

- [Shell](shell.md): the exit status, any log path and the last 2,048
  UTF-16 code units of output. The source contains the whole result
  the runner retained, including its header.
- Codemode and extension tools: the first 2,048 UTF-16 code units for
  results over 16,384 and 32,000 units respectively. See the
  [limits](../packages/domain/src/limits.ts) and
  [preview](../packages/model/src/tools/result.ts).
- [File reads](commands.md#tools) return the requested page directly.

## Search and read saved tool output

Use `context_search` with a keyword query to find source IDs and chunk
numbers. Use `context_get` with an ID and optional inclusive `from`
and `to` chunk numbers. Direct calls show numbered chunks and where to
continue. In [Codemode](commands.md#codemode), `tools.context.search`
returns an array of hits with `id`, `ordinal`, `title` and `snippet`.
`tools.context.get` returns the selected text without labels or a page
break.

```js
const [hit] = await tools.context.search({ query: 'FAIL' });
if (!hit) return [];
const log = await tools.context.get({ id: hit.id });
return log.split('\n').filter((line) => line.includes('FAIL'));
```

## Turn off the context sidecar

With the sidecar off in F2, direct shell calls return the
[output tail](shell.md). Long script and extension results show the
beginning and end. Neither
[context tool](../packages/model/src/tools/context.ts) is available.

## How long saved output is kept

[Stored output](../packages/store/src/context.ts) is unencrypted and
scoped to the workspace and session. At
[launch](../apps/terminal/src/open-app.ts), svarness removes sources
older than seven days for this workspace.
